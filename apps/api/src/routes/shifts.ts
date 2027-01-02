import { schema } from '@tably/db/pg';
import {
  CASH_TOLERANCE_MINOR,
  CREDIT_PAID_REASON,
  cashExpenseReason,
  cashMovementInputSchema,
  closeShiftSchema,
  countResultSchema,
  countShiftSchema,
  drawerExpenseCategoriesSchema,
  errorResponseSchema,
  openShiftSchema,
  shiftReportSchema,
  shiftSchema,
  tradingDay,
  uuidSchema,
  type PaymentMethod,
  type Shift,
  type ShiftReport,
} from '@tably/domain';
import {
  checkDebtPayment,
  countOutcome,
  drawerTotals,
  shiftReport,
  shiftView,
  type ShiftFacts,
} from '@tably/pos-core';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { makeAuthorise } from '../approval';
import type { AuthService } from '../auth/service';
import { canAccessLocation, conflict, isUniqueViolation } from '../authz';
import { assertNotOwn, holderIn, loadAccounts, lockAccount } from '../customers/accounts';
import { postDrawerCredit } from '../customers/till';
import { withTenant, type Db, type Tx } from '../db';
import { assertVenue } from '../head-office';
import { drawerExpenseCategories, postDrawerExpense } from '../drawer-expense';
import { AppError, forbidden, notFound } from '../errors';
import { lockBank } from '../finance/bank';
import type { LedgerService } from '../ledger/ledger-service';
import { postCashMovement, postDrawerClose } from '../ledger/postings';
import { assertNotRelayOwned } from '../relay/owned';
import { drawerCounted, loadOrders } from './orders';

const {
  businesses,
  locations,
  memberships,
  users,
  orders,
  orderLines,
  payments,
  refundLines,
  shifts,
  cashMovements,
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

type ShiftRow = typeof shifts.$inferSelect;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The drawer's cash so far: expected = float + cash taken - cash refunded + in - out. */
export async function drawerCash(tx: Tx, row: ShiftRow) {
  const cash = await tx
    .select({ kind: payments.kind, amount: payments.amountMinor, tip: payments.tipMinor })
    .from(payments)
    .where(and(eq(payments.shiftId, row.id), eq(payments.method, 'cash')));
  const moves = await tx
    .select()
    .from(cashMovements)
    .where(eq(cashMovements.shiftId, row.id))
    .orderBy(asc(cashMovements.createdAt));
  const totals = drawerTotals(
    row.openingFloatMinor,
    cash.map((c) => ({
      kind: c.kind as 'payment' | 'refund',
      amountMinor: c.amount,
      tipMinor: c.tip,
    })),
    moves.map((m) => ({ kind: m.kind as 'in' | 'out', amountMinor: m.amountMinor })),
  );
  return { moves, ...totals };
}

/** The stored shift as pos-core reads it. */
export const shiftFacts = (row: ShiftRow): ShiftFacts => ({
  id: row.id,
  locationId: row.locationId,
  drawerName: row.drawerName,
  status: row.status as Shift['status'],
  openingFloatMinor: row.openingFloatMinor,
  openedByName: row.openedByName,
  openedAt: row.openedAt.toISOString(),
  countedAt: iso(row.countedAt),
  countedByName: row.countedByName,
  expectedMinor: row.expectedMinor,
  countedMinor: row.countedMinor,
  differenceMinor: row.differenceMinor,
  countDetail: row.countDetail,
  closedByName: row.closedByName,
  closeApprovedByName: row.closeApprovedByName,
  closedAt: iso(row.closedAt),
});

/** The shift as the API shows it (blind count rules in pos-core `shiftView`). */
export async function shiftDto(tx: Tx, row: ShiftRow, reveal = false): Promise<Shift> {
  const { moves, ...cash } = await drawerCash(tx, row);
  return shiftView(
    shiftFacts(row),
    cash,
    moves.map((m) => ({
      id: m.id,
      kind: m.kind as 'in' | 'out',
      amountMinor: m.amountMinor,
      reason: m.reason,
      createdByName: m.createdByName,
      approvedByName: m.approvedByName,
      createdAt: m.createdAt.toISOString(),
    })),
    reveal,
  );
}

export const shiftRoutes: FastifyPluginAsyncZod<{
  db: Db;
  auth: AuthService;
  ledger: LedgerService;
}> = async (app, { db, auth, ledger }) => {
  const authorise = makeAuthorise(auth);
  const usePos = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use'))
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
  };

  async function requireLocation(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    if (!canAccessLocation(req.user, loc))
      throw forbidden('That location is outside your access', 'OUT_OF_SCOPE');
    return loc;
  }

  async function getShift(tx: Tx, req: FastifyRequest, id: string, lock = false) {
    const q = tx.select().from(shifts).where(eq(shifts.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Shift not found');
    if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
      throw forbidden('That shift is outside your access', 'OUT_OF_SCOPE');
    return row;
  }

  async function whoAmI(tx: Tx, membershipId: string) {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  /** What a drawer entry needs: today's trading day at the location, and the currency. */
  async function drawerDay(tx: Tx, row: ShiftRow) {
    const [place] = await tx
      .select({ location: locations, currency: businesses.currency })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, row.locationId));
    if (!place) throw notFound('Location not found');
    return {
      entryDate: tradingDay(new Date(), place.location.timezone, place.location.dayRolloverHour),
      currency: place.currency,
    };
  }

  /** X report while open, Z report once closed. */
  async function report(tx: Tx, row: ShiftRow): Promise<ShiftReport> {
    const [place] = await tx
      .select({ location: locations, business: businesses })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, row.locationId));
    if (!place) throw notFound('Location not found');
    const from = row.openedAt;
    const to = row.closedAt ?? new Date();
    const within = (col: AnyPgColumn) => sql`${col} between ${from} and ${to}`;

    const paidRows = await tx
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.locationId, row.locationId),
          eq(orders.status, 'paid'),
          within(orders.closedAt),
        ),
      );
    const paid = await loadOrders(tx, paidRows);
    const money = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.locationId, row.locationId), within(payments.createdAt)));
    const given = money.filter((p) => p.kind === 'refund');
    const refundParts = given.length
      ? await tx
          .select({
            netMinor: refundLines.netMinor,
            taxMinor: refundLines.taxMinor,
            discountMinor: refundLines.discountMinor,
          })
          .from(refundLines)
          .where(
            inArray(
              refundLines.paymentId,
              given.map((g) => g.id),
            ),
          )
      : [];
    const voided = await tx
      .select({ line: orderLines })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orders.locationId, row.locationId),
          eq(orderLines.status, 'void'),
          within(orderLines.voidedAt),
        ),
      )
      .orderBy(asc(orderLines.voidedAt));

    return shiftReport({
      shift: await shiftDto(tx, row, true),
      businessName: place.business.name,
      locationName: place.location.name,
      timezone: place.location.timezone,
      from: from.toISOString(),
      to: to.toISOString(),
      paid,
      money: money.map((p) => ({
        kind: p.kind as 'payment' | 'refund',
        method: p.method as PaymentMethod,
        amountMinor: p.amountMinor,
        tipMinor: p.tipMinor,
      })),
      refundParts,
      voids: voided.map(({ line }) => line),
    });
  }

  app.get(
    '/locations/:locationId/shift',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary: "The location's open drawer shift, if any",
        security: bearer,
        params: locationParam,
        response: { 200: z.object({ shift: shiftSchema.nullable() }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        const [row] = await tx
          .select()
          .from(shifts)
          .where(and(eq(shifts.locationId, loc.id), eq(shifts.status, 'open')));
        return { shift: row ? await shiftDto(tx, row) : null };
      }),
  );

  app.get(
    '/locations/:locationId/expense-categories',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary: 'Expense categories cash from the drawer can be spent on',
        security: bearer,
        params: locationParam,
        response: { 200: drawerExpenseCategoriesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        return { categories: await drawerExpenseCategories(tx, loc.businessId) };
      }),
  );

  app.get(
    '/shifts/:id',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary: 'One drawer shift (blind: no expected cash until it is counted)',
        security: bearer,
        params: idParam,
        response: { 200: shiftSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        shiftDto(tx, await getShift(tx, req, req.params.id)),
      ),
  );

  app.post(
    '/locations/:locationId/shifts',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary: 'Open the cash drawer with a float',
        security: bearer,
        params: locationParam,
        body: openShiftSchema,
        response: { 201: shiftSchema, ...errors },
      },
    },
    async (req, reply) => {
      try {
        const shift = await withTenant(db, req.user.org, async (tx) => {
          const loc = await requireLocation(tx, req, req.params.locationId);
          await assertNotRelayOwned(tx, loc.id);
          await assertVenue(tx, loc.id);
          const [row] = await tx
            .insert(shifts)
            .values({
              orgId: req.user.org,
              businessId: loc.businessId,
              locationId: loc.id,
              drawerName: req.body.drawerName ?? 'Drawer 1',
              openingFloatMinor: req.body.openingFloatMinor,
              openedByMembershipId: req.user.mid,
              openedByName: await whoAmI(tx, req.user.mid),
            })
            .returning();
          return shiftDto(tx, row!);
        });
        return reply.code(201).send(shift);
      } catch (error) {
        if (isUniqueViolation(error))
          throw conflict('A drawer is already open here: close it first', 'SHIFT_OPEN');
        throw error;
      }
    },
  );

  app.post(
    '/shifts/:id/cash',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary:
          'Put cash into the drawer or take it out, with a reason; an expense names its category, a guest paying what they owe their `customerId` (once per `id`)',
        security: bearer,
        params: idParam,
        body: cashMovementInputSchema,
        response: { 200: shiftSchema, ...errors },
      },
    },
    async (req) => {
      const b = req.body;
      if (b.customerId && !req.user.perms.includes('payments:take'))
        throw forbidden('Your role does not take payments', 'MISSING_PERMISSION');
      // Taking cash out needs a manager.
      const approvedBy =
        b.kind === 'out' ? await authorise(req, 'shifts:manage', b.approval) : null;
      return withTenant(db, req.user.org, async (tx) => {
        // Bank, account, then drawer: the same order as a payment taken in HQ.
        if (b.customerId) {
          await lockBank(tx, (await getShift(tx, req, req.params.id)).businessId);
          await lockAccount(tx, b.customerId);
        }
        const row = await getShift(tx, req, req.params.id, true);
        await assertNotRelayOwned(tx, row.locationId);
        if (b.id) {
          const [same] = await tx.select().from(cashMovements).where(eq(cashMovements.id, b.id));
          if (same) {
            if (
              same.shiftId === row.id &&
              same.kind === b.kind &&
              same.amountMinor === b.amountMinor
            )
              return shiftDto(tx, row);
            throw conflict('This was already used for other cash', 'CASH_EXISTS');
          }
        }
        if (row.status !== 'open') throw conflict('This shift is closed', 'SHIFT_CLOSED');
        if (row.countedAt) throw drawerCounted();
        const category = b.accountId
          ? (await drawerExpenseCategories(tx, row.businessId)).find((c) => c.id === b.accountId)
          : undefined;
        if (b.accountId && !category)
          throw new AppError(400, 'NOT_AN_EXPENSE_ACCOUNT', 'Choose an expense category in use');
        if (b.customerId) {
          const { name } = await holderIn(tx, row.businessId, b.customerId);
          await assertNotOwn(tx, b.customerId, [req.user.sub], 'takes a payment for');
          const account = (await loadAccounts(tx, row.businessId, [b.customerId])).get(
            b.customerId,
          );
          // What a colleague owes is for people who may approve it.
          const shown = !account?.staff || req.user.perms.includes('customers:manage');
          checkDebtPayment(b.amountMinor, account?.owedMinor ?? 0, name, shown);
        }
        const now = await drawerCash(tx, row);
        if (b.kind === 'out' && b.amountMinor > now.expectedMinor)
          throw conflict('There is not that much cash in the drawer', 'NOT_ENOUGH_CASH');
        const byName = await whoAmI(tx, req.user.mid);
        const [move] = await tx
          .insert(cashMovements)
          .values({
            id: b.id,
            orgId: row.orgId,
            shiftId: row.id,
            kind: b.kind,
            amountMinor: b.amountMinor,
            reason: category
              ? cashExpenseReason(category.name, b.reason)
              : b.customerId
                ? CREDIT_PAID_REASON
                : b.reason,
            createdByName: byName,
            approvedByName: approvedBy,
          })
          .returning({ id: cashMovements.id });
        if (category)
          await postDrawerExpense(tx, ledger, {
            shift: row,
            ...(await drawerDay(tx, row)),
            movementId: move!.id,
            amountMinor: b.amountMinor,
            accountId: category.id,
            note: b.reason || null,
            byName,
          });
        else if (b.customerId)
          await postDrawerCredit(tx, ledger, {
            shift: row,
            ...(await drawerDay(tx, row)),
            movementId: move!.id,
            customerId: b.customerId,
            amountMinor: b.amountMinor,
            byName,
          });
        // Cash in: debit cash on hand, credit cash in transit. Paid out: debit paid outs, credit cash.
        else
          await postCashMovement(tx, ledger, {
            shift: row,
            ...(await drawerDay(tx, row)),
            movementId: move!.id,
            kind: b.kind,
            amountMinor: b.amountMinor,
            reason: b.reason,
          });
        return shiftDto(tx, row);
      });
    },
  );

  const outcome = countOutcome;
  const outsideTolerance = (row: ShiftRow) =>
    Math.abs(row.differenceMinor ?? 0) > CASH_TOLERANCE_MINOR;

  app.post(
    '/shifts/:id/count',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary:
          'Submit the blind count: it is saved, and only now are the expected amount and the difference shown. A recount needs a manager.',
        security: bearer,
        params: idParam,
        body: countShiftSchema,
        response: { 200: countResultSchema, ...errors },
      },
    },
    async (req) => {
      // The counter has seen the expected cash after a count: counting again needs a manager.
      const recount = await withTenant(db, req.user.org, async (tx) => {
        const row = await getShift(tx, req, req.params.id);
        if (row.status !== 'open') throw conflict('This shift is closed', 'SHIFT_CLOSED');
        return row.countedAt !== null;
      });
      const approvedBy = recount ? await authorise(req, 'shifts:manage', req.body.approval) : null;
      return withTenant(db, req.user.org, async (tx) => {
        const row = await getShift(tx, req, req.params.id, true);
        await assertNotRelayOwned(tx, row.locationId);
        if (row.status !== 'open') throw conflict('This shift is closed', 'SHIFT_CLOSED');
        if (row.countedAt && !recount)
          throw conflict('Someone else just counted this drawer', 'COUNT_CHANGED');
        const result = outcome((await drawerCash(tx, row)).expectedMinor, req.body.count);
        const who = await whoAmI(tx, req.user.mid);
        await tx
          .update(shifts)
          .set({
            countedAt: new Date(),
            countedByName: approvedBy ? `${who} (recount approved by ${approvedBy})` : who,
            expectedMinor: result.expectedMinor,
            countedMinor: result.countedMinor,
            differenceMinor: result.differenceMinor,
            countDetail: req.body.count,
          })
          .where(eq(shifts.id, row.id));
        return result;
      });
    },
  );

  app.post(
    '/shifts/:id/close',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary:
          'Close the drawer with the submitted count; over or short beyond the tolerance needs a manager',
        security: bearer,
        params: idParam,
        body: closeShiftSchema,
        response: { 200: z.object({ shift: shiftSchema, report: shiftReportSchema }), ...errors },
      },
    },
    async (req) => {
      const counted = (row: ShiftRow) => {
        if (row.status !== 'open') throw conflict('This shift is closed', 'SHIFT_CLOSED');
        if (!row.countedAt) throw conflict('Count the drawer before closing', 'NOT_COUNTED');
        return row;
      };
      // Approval is checked before the shift is locked: the PIN check has its own transaction.
      const preview = await withTenant(db, req.user.org, async (tx) =>
        counted(await getShift(tx, req, req.params.id)),
      );
      const approvedBy = outsideTolerance(preview)
        ? await authorise(req, 'shifts:manage', req.body.approval)
        : null;
      return withTenant(db, req.user.org, async (tx) => {
        const row = counted(await getShift(tx, req, req.params.id, true));
        await assertNotRelayOwned(tx, row.locationId);
        // No cash moves after the count, so the drawer must still hold what was expected then.
        if ((await drawerCash(tx, row)).expectedMinor !== row.expectedMinor)
          throw conflict('The drawer changed after the count. Count again.', 'COUNT_CHANGED');
        // A recount may have happened since the preview: confirm the approval still covers it.
        if (
          outsideTolerance(row) &&
          approvedBy === null &&
          !req.user.perms.includes('shifts:manage')
        )
          throw conflict('The count changed. Close again.', 'COUNT_CHANGED');
        const [closed] = await tx
          .update(shifts)
          .set({
            status: 'closed',
            closedAt: new Date(),
            closedByName: await whoAmI(tx, req.user.mid),
            closeApprovedByName: approvedBy,
          })
          .where(eq(shifts.id, row.id))
          .returning();
        await postDrawerClose(tx, ledger, {
          shift: row,
          ...(await drawerDay(tx, row)),
          countedMinor: row.countedMinor ?? 0,
          differenceMinor: row.differenceMinor ?? 0,
        });
        return { shift: await shiftDto(tx, closed!), report: await report(tx, closed!) };
      });
    },
  );

  app.get(
    '/shifts/:id/report',
    {
      preHandler: usePos,
      schema: {
        tags: ['shifts'],
        summary:
          'X report (open shift) or Z report (closed): sales, tax, tips, payments, refunds, voids',
        security: bearer,
        params: idParam,
        response: { 200: shiftReportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await getShift(tx, req, req.params.id);
        // Blind count: before the drawer is counted, only a manager may see its cash.
        if (row.status === 'open' && !row.countedAt && !req.user.perms.includes('shifts:manage'))
          throw forbidden(
            'Only a manager can run an X report before the drawer is counted',
            'MISSING_PERMISSION',
          );
        return report(tx, row);
      }),
  );
};
