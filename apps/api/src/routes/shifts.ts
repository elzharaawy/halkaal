import { schema } from '@tably/db/pg';
import {
  CASH_TOLERANCE_MINOR,
  cashMovementInputSchema,
  closeShiftSchema,
  computeTax,
  countResultSchema,
  countShiftSchema,
  countTotal,
  errorResponseSchema,
  openShiftSchema,
  PAYMENT_METHODS,
  shiftReportSchema,
  shiftSchema,
  tradingDay,
  uuidSchema,
  type CurrencyCode,
  type DrawerCount,
  type Shift,
  type ShiftReport,
} from '@tably/domain';
import { cashMovementEntry, cashOverShortEntry } from '@tably/ledger';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { makeAuthorise } from '../approval';
import type { AuthService } from '../auth/service';
import { canAccessLocation, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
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
async function drawerCash(tx: Tx, row: ShiftRow) {
  const cash = await tx
    .select({ kind: payments.kind, amount: payments.amountMinor, tip: payments.tipMinor })
    .from(payments)
    .where(and(eq(payments.shiftId, row.id), eq(payments.method, 'cash')));
  const moves = await tx
    .select()
    .from(cashMovements)
    .where(eq(cashMovements.shiftId, row.id))
    .orderBy(asc(cashMovements.createdAt));
  const taken = cash.filter((c) => c.kind === 'payment');
  const cashSalesMinor = taken.reduce((s, c) => s + c.amount, 0);
  const cashTipsMinor = taken.reduce((s, c) => s + c.tip, 0);
  const cashRefundsMinor = cash
    .filter((c) => c.kind === 'refund')
    .reduce((s, c) => s + c.amount + c.tip, 0);
  const paidInMinor = moves.filter((m) => m.kind === 'in').reduce((s, m) => s + m.amountMinor, 0);
  const paidOutMinor = moves.filter((m) => m.kind === 'out').reduce((s, m) => s + m.amountMinor, 0);
  const expectedMinor =
    row.openingFloatMinor +
    cashSalesMinor +
    cashTipsMinor -
    cashRefundsMinor +
    paidInMinor -
    paidOutMinor;
  return {
    moves,
    cashSalesMinor,
    cashTipsMinor,
    cashRefundsMinor,
    paidInMinor,
    paidOutMinor,
    expectedMinor,
  };
}

/**
 * The shift as the API shows it. Blind count: while the shift is open and not yet counted, the
 * expected cash and the cash takings it is made of are null (`reveal` is for a manager's X report).
 */
async function shiftDto(tx: Tx, row: ShiftRow, reveal = false): Promise<Shift> {
  const cash = await drawerCash(tx, row);
  const blind = row.status === 'open' && row.countedAt === null && !reveal;
  const hidden = (n: number) => (blind ? null : n);
  return {
    id: row.id,
    locationId: row.locationId,
    drawerName: row.drawerName,
    status: row.status as Shift['status'],
    openedAt: row.openedAt.toISOString(),
    openedByName: row.openedByName,
    openingFloatMinor: row.openingFloatMinor,
    cashSalesMinor: hidden(cash.cashSalesMinor),
    cashTipsMinor: hidden(cash.cashTipsMinor),
    cashRefundsMinor: hidden(cash.cashRefundsMinor),
    paidInMinor: cash.paidInMinor,
    paidOutMinor: cash.paidOutMinor,
    movements: cash.moves.map((m) => ({
      id: m.id,
      kind: m.kind as 'in' | 'out',
      amountMinor: m.amountMinor,
      reason: m.reason,
      createdByName: m.createdByName,
      approvedByName: m.approvedByName,
      createdAt: m.createdAt.toISOString(),
    })),
    // Once counted, the shift keeps what was expected at the count (no cash moves after it).
    expectedMinor: hidden(row.expectedMinor ?? cash.expectedMinor),
    countedAt: iso(row.countedAt),
    countedByName: row.countedByName,
    countedMinor: row.countedMinor,
    countDetail: row.countDetail,
    differenceMinor: row.differenceMinor,
    closedAt: iso(row.closedAt),
    closedByName: row.closedByName,
    closeApprovedByName: row.closeApprovedByName,
  };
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

  /** What a drawer entry needs: account ids by code, today's trading day and the currency. */
  async function ledgerContext(tx: Tx, row: ShiftRow) {
    const [place] = await tx
      .select({ location: locations, currency: businesses.currency })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, row.locationId));
    if (!place) throw notFound('Location not found');
    const account = await ledger.accountsByCode(tx, row.businessId);
    return {
      base: {
        orgId: row.orgId,
        businessId: row.businessId,
        locationId: row.locationId,
        entryDate: tradingDay(new Date(), place.location.timezone, place.location.dayRolloverHour),
        currency: place.currency as CurrencyCode,
        cashAccountId: account('1000'),
      },
      account,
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
    const taxes = new Map<number, number>();
    for (const o of paid)
      for (const l of o.lines)
        if (l.status !== 'void')
          taxes.set(l.taxRatePpm, (taxes.get(l.taxRatePpm) ?? 0) + l.taxMinor);
    const netSalesMinor = paid.reduce((s, o) => s + o.subtotalMinor, 0);
    const taxMinor = paid.reduce((s, o) => s + o.taxMinor, 0);

    const money = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.locationId, row.locationId), within(payments.createdAt)));
    const taken = money.filter((p) => p.kind === 'payment');
    const given = money.filter((p) => p.kind === 'refund');
    const refundParts = given.length
      ? await tx
          .select({ net: refundLines.netMinor, tax: refundLines.taxMinor })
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
    const voids = voided.map(({ line: l }) => ({
      name: l.name,
      quantity: l.quantity,
      amountMinor: computeTax(l.unitPriceMinor * l.quantity, l.taxRatePpm).grossMinor,
      reason: l.voidReason,
      approvedByName: l.voidApprovedByName,
    }));

    return {
      kind: row.status === 'closed' ? 'Z' : 'X',
      businessName: place.business.name,
      locationName: place.location.name,
      timezone: place.location.timezone,
      from: from.toISOString(),
      to: to.toISOString(),
      shift: await shiftDto(tx, row, true),
      orders: paid.length,
      covers: paid.reduce((s, o) => s + o.covers, 0),
      netSalesMinor,
      taxMinor,
      taxes: [...taxes]
        .filter(([, t]) => t > 0)
        .sort(([a], [b]) => b - a)
        .map(([ratePpm, t]) => ({ ratePpm, taxMinor: t })),
      grossSalesMinor: netSalesMinor + taxMinor,
      tipsMinor: taken.reduce((s, p) => s + p.tipMinor, 0),
      payments: PAYMENT_METHODS.map((method) => {
        const of = taken.filter((p) => p.method === method);
        return {
          method,
          count: of.length,
          amountMinor: of.reduce((s, p) => s + p.amountMinor, 0),
          tipMinor: of.reduce((s, p) => s + p.tipMinor, 0),
        };
      }),
      refunds: {
        count: given.length,
        netMinor: refundParts.reduce((s, r) => s + r.net, 0),
        taxMinor: refundParts.reduce((s, r) => s + r.tax, 0),
        tipMinor: given.reduce((s, p) => s + p.tipMinor, 0),
        amountMinor: given.reduce((s, p) => s + p.amountMinor + p.tipMinor, 0),
        byMethod: PAYMENT_METHODS.map((method) => {
          const of = given.filter((p) => p.method === method);
          return {
            method,
            count: of.length,
            amountMinor: of.reduce((s, p) => s + p.amountMinor + p.tipMinor, 0),
          };
        }),
      },
      voids: {
        count: voids.length,
        amountMinor: voids.reduce((s, v) => s + v.amountMinor, 0),
        lines: voids,
      },
    };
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
        summary: 'Put cash into the drawer or take it out (paid out), with a reason',
        security: bearer,
        params: idParam,
        body: cashMovementInputSchema,
        response: { 200: shiftSchema, ...errors },
      },
    },
    async (req) => {
      const b = req.body;
      // Taking cash out needs a manager.
      const approvedBy =
        b.kind === 'out' ? await authorise(req, 'shifts:manage', b.approval) : null;
      return withTenant(db, req.user.org, async (tx) => {
        const row = await getShift(tx, req, req.params.id, true);
        if (row.status !== 'open') throw conflict('This shift is closed', 'SHIFT_CLOSED');
        if (row.countedAt) throw drawerCounted();
        const now = await drawerCash(tx, row);
        if (b.kind === 'out' && b.amountMinor > now.expectedMinor)
          throw conflict('There is not that much cash in the drawer', 'NOT_ENOUGH_CASH');
        const [move] = await tx
          .insert(cashMovements)
          .values({
            orgId: row.orgId,
            shiftId: row.id,
            kind: b.kind,
            amountMinor: b.amountMinor,
            reason: b.reason,
            createdByName: await whoAmI(tx, req.user.mid),
            approvedByName: approvedBy,
          })
          .returning({ id: cashMovements.id });
        // Cash in: debit cash on hand, credit cash in transit. Paid out: debit paid outs, credit cash.
        const { base, account } = await ledgerContext(tx, row);
        await ledger.postInTx(
          tx,
          cashMovementEntry({
            ...base,
            movementId: move!.id,
            kind: b.kind,
            amountMinor: b.amountMinor,
            reason: b.reason,
            cashInAccountId: account('1020'),
            paidOutAccountId: account('6200'),
          }),
        );
        return shiftDto(tx, row);
      });
    },
  );

  const outcome = (expectedMinor: number, count: DrawerCount) => {
    const countedMinor = countTotal(count);
    const differenceMinor = countedMinor - expectedMinor;
    return {
      countedMinor,
      expectedMinor,
      differenceMinor,
      needsApproval: Math.abs(differenceMinor) > CASH_TOLERANCE_MINOR,
    };
  };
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
        // Over or short goes to cash over/short; a drawer that balances posts nothing.
        const { base, account } = await ledgerContext(tx, row);
        const overShort = cashOverShortEntry({
          ...base,
          shiftId: row.id,
          drawerName: row.drawerName,
          differenceMinor: row.differenceMinor ?? 0,
          overShortAccountId: account('6100'),
        });
        if (overShort) await ledger.postInTx(tx, overShort);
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
