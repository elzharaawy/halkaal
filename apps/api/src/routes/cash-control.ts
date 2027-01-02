import { schema } from '@tably/db/pg';
import {
  CASH_CONTROL_RELAY_VERSION,
  cashierQuerySchema,
  cashierScreenSchema,
  checkPaymentSchema,
  errorResponseSchema,
  hqCloseSchema,
  hqCloseViewSchema,
  paymentCheckState,
  paymentCheckStateSchema,
  paymentsToCheckSchema,
  tradingDay,
  uuidSchema,
  type PaymentMethod,
  type Permission,
} from '@tably/domain';
import { cashierScreen, checkPaymentCheck, closeFromHq, drawerDay } from '@tably/pos-core';
import { and, asc, eq, gte } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation, conflict, isUniqueViolation } from '../authz';
import { checksOf, listToCheck, lockPaymentCheck } from '../cash/control';
import { expireForShift, hqCloseView } from '../cash/hq-close';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
import { postDrawerClose } from '../ledger/postings';
import { memberName } from '../orders/moves';
import { relaysBehind } from '../relay/behind';
import { venueLink } from '../relay/link';
import { relayAges } from '../relay/older';
import { assertNotRelayOwned } from '../relay/owned';
import { loadOrders } from './orders';
import { drawerCash, shiftDto, shiftFacts } from './shifts';

const {
  businesses,
  hqShiftCloses,
  locations,
  memberships,
  orders,
  paymentChecks,
  payments,
  shifts,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const idParam = z.object({ id: uuidSchema });
const locationParam = z.object({ locationId: uuidSchema });

/** Cash control (docs/phase-10-plan.md, part 3): the cashier screen, checking payments, and closing a drawer from HQ. */
export const cashControlRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  /** On the till, with this permission. */
  const onTill = (permission: Permission) => async (req: FastifyRequest) => {
    await app.requireAuth(req);
    for (const p of ['pos:use', permission])
      if (!req.user.perms.includes(p))
        throw forbidden(`Missing permission ${p}`, 'MISSING_PERMISSION');
  };

  async function requireLocation(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    if (!canAccessLocation(req.user, loc))
      throw forbidden('That location is outside your access', 'OUT_OF_SCOPE');
    return loc;
  }

  // ─── the cashier screen ─────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/cashier',
    {
      preHandler: onTill('shifts:cashier'),
      schema: {
        tags: ['shifts'],
        summary:
          'The cashier screen: the open drawer, its payments by method, cash in and out, and unpaid bills. Totals only with `totals=1`.',
        security: bearer,
        params: locationParam,
        querystring: cashierQuerySchema,
        response: { 200: cashierScreenSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        const [row] = await tx
          .select()
          .from(shifts)
          .where(and(eq(shifts.locationId, loc.id), eq(shifts.status, 'open')));
        // The X report's money: everything taken here since the drawer was opened.
        const money = row
          ? await tx
              .select()
              .from(payments)
              .where(and(eq(payments.locationId, loc.id), gte(payments.createdAt, row.openedAt)))
          : [];
        const open = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.locationId, loc.id), eq(orders.status, 'open')))
          .orderBy(asc(orders.openedAt));
        return cashierScreen({
          shift: row ? await shiftDto(tx, row, true) : null,
          drawer: row ? drawerDay(row.openedAt.toISOString(), loc) : null,
          now: new Date(),
          money: money.map((p) => ({
            kind: p.kind as 'payment' | 'refund',
            method: p.method as PaymentMethod,
            amountMinor: p.amountMinor,
            tipMinor: p.tipMinor,
          })),
          open: await loadOrders(tx, open),
          shown: req.query.totals === '1',
        });
      }),
  );

  // ─── checking payments ──────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/payments-to-check',
    {
      preHandler: onTill('payments:confirm'),
      schema: {
        tags: ['shifts'],
        summary:
          'Payments waiters took that nobody has confirmed yet, those with a problem included',
        security: bearer,
        params: locationParam,
        response: { 200: paymentsToCheckSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        return { payments: await listToCheck(tx, loc.id, req.user.sub), on: loc.checkPayments };
      }),
  );

  app.post(
    '/payments/:id/check',
    {
      preHandler: onTill('payments:confirm'),
      schema: {
        tags: ['shifts'],
        summary:
          'Confirm a payment a waiter took, or report a problem with it. The payment, the bill and the books stay as they are.',
        security: bearer,
        params: idParam,
        body: checkPaymentSchema,
        response: { 200: z.object({ check: paymentCheckStateSchema }), ...errors },
      },
    },
    async (req) => {
      const b = req.body;
      return withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .select({ p: payments, userId: memberships.userId })
          .from(payments)
          .innerJoin(memberships, eq(memberships.id, payments.takenByMembershipId))
          .where(eq(payments.id, req.params.id));
        if (!row) throw notFound('Payment not found');
        const { p } = row;
        if (!canAccessLocation(req.user, { id: p.locationId, businessId: p.businessId }))
          throw forbidden('That payment is outside your access', 'OUT_OF_SCOPE');
        await assertNotRelayOwned(tx, p.locationId);
        await lockPaymentCheck(tx, p.id);
        const state = async () =>
          paymentCheckState(p.toCheck, (await checksOf(tx, [p.id])).get(p.id) ?? []);
        const [same] = await tx.select().from(paymentChecks).where(eq(paymentChecks.id, b.id));
        if (same) {
          if (same.paymentId === p.id && same.outcome === b.outcome)
            return { check: (await state())! };
          throw conflict('That was already sent for another payment', 'CHECK_EXISTS');
        }
        checkPaymentCheck(await state(), b.outcome, row.userId === req.user.sub);
        await tx.insert(paymentChecks).values({
          id: b.id,
          orgId: p.orgId,
          businessId: p.businessId,
          locationId: p.locationId,
          orderId: p.orderId,
          paymentId: p.id,
          outcome: b.outcome,
          note: b.note || null,
          byMembershipId: req.user.mid,
          byName: await memberName(tx, req.user.mid),
          checkedAt: new Date(),
        });
        return { check: (await state())! };
      });
    },
  );

  // ─── closing a drawer from HQ ───────────────────────────────────────────────

  app.post(
    '/shifts/:id/close-from-hq',
    {
      preHandler: app.requirePermission('shifts:manage'),
      schema: {
        tags: ['shifts'],
        summary:
          'Close a drawer from HQ with the cash counted and a reason. At a location with a Relay it answers 202: the Relay closes it, and says so with its next batches.',
        security: bearer,
        params: idParam,
        body: hqCloseSchema,
        response: { 200: hqCloseViewSchema, 202: hqCloseViewSchema, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      try {
        const close = await withTenant(db, req.user.org, async (tx) => {
          const [row] = await tx
            .select()
            .from(shifts)
            .where(eq(shifts.id, req.params.id))
            .for('update');
          if (!row) throw notFound('Shift not found');
          if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
            throw forbidden('That shift is outside your access', 'OUT_OF_SCOPE');
          const [same] = await tx.select().from(hqShiftCloses).where(eq(hqShiftCloses.id, b.id));
          if (same) {
            if (same.shiftId === row.id && same.countedMinor === b.countedMinor)
              return hqCloseView(same);
            throw conflict('That was already sent for another drawer', 'CLOSE_EXISTS');
          }
          const now = new Date();
          const byName = await memberName(tx, req.user.mid);
          const { closing } = closeFromHq(
            shiftFacts(row),
            (await drawerCash(tx, row)).expectedMinor,
            b,
            byName,
            now,
          );
          const asked = {
            id: b.id,
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            shiftId: row.id,
            countedMinor: b.countedMinor,
            seenExpectedMinor: b.seen.expectedMinor,
            seenCountedMinor: b.seen.countedMinor,
            reason: b.reason,
            requestedByMembershipId: req.user.mid,
            requestedByName: byName,
          };
          if ((await venueLink(tx, row.locationId)) !== 'cloud') {
            await assertRelayCanClose(tx, row);
            await expireForShift(tx, row.id);
            const [waiting] = await tx.insert(hqShiftCloses).values(asked).returning();
            return hqCloseView(waiting!);
          }
          const at = (s: string | null) => (s ? new Date(s) : null);
          await tx
            .update(shifts)
            .set({
              ...closing,
              countedAt: at(closing.countedAt),
              closedAt: at(closing.closedAt),
            })
            .where(eq(shifts.id, row.id));
          const [place] = await tx
            .select({
              timezone: locations.timezone,
              dayRolloverHour: locations.dayRolloverHour,
              currency: businesses.currency,
            })
            .from(locations)
            .innerJoin(businesses, eq(businesses.id, locations.businessId))
            .where(eq(locations.id, row.locationId));
          // The same entries as a drawer closed on the till (`routes/shifts.ts`), on the same day.
          await postDrawerClose(tx, ledger, {
            shift: row,
            entryDate: tradingDay(now, place!.timezone, place!.dayRolloverHour),
            currency: place!.currency,
            countedMinor: b.countedMinor,
            differenceMinor: closing.differenceMinor ?? 0,
          });
          const [done] = await tx
            .insert(hqShiftCloses)
            .values({ ...asked, status: 'done', endedAt: now })
            .returning();
          return hqCloseView(done!);
        });
        return reply.code(close.status === 'waiting' ? 202 : 200).send(close);
      } catch (error) {
        // One asked at a time: somebody else's is on its way to the Relay.
        if (isUniqueViolation(error))
          throw conflict(
            'Somebody asked to close this drawer a moment ago. Wait for the answer.',
            'CLOSE_WAITING',
          );
        throw error;
      }
    },
  );

  /** The Relay must be there to answer, new enough to understand, and the cloud must have heard all it did. */
  async function assertRelayCanClose(tx: Tx, row: typeof shifts.$inferSelect) {
    if ((await venueLink(tx, row.locationId)) === 'relay_offline')
      throw conflict(
        'The Relay at this location cannot be reached, so its drawer cannot be closed from here. Close it on the till, or try again when it is back.',
        'RELAY_OFFLINE',
      );
    const age = (await relayAges(tx, [row.locationId], CASH_CONTROL_RELAY_VERSION)).get(
      row.locationId,
    );
    if (age?.older)
      throw conflict(
        `The Relay at this location is too old for this: it needs ${CASH_CONTROL_RELAY_VERSION}. Close the drawer on the till.`,
        'RELAY_TOO_OLD',
      );
    const [behind] = await relaysBehind(tx, row.businessId, row.locationId);
    if (behind && behind.held > 0)
      throw conflict(
        'Some changes from this location wait under Devices > Sync. Settle them first, or close the drawer on the till.',
        'SYNC_PROBLEMS',
      );
  }
};
