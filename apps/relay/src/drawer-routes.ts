import { schema } from '@tably/db/sqlite';
import {
  CASH_TOLERANCE_MINOR,
  cashExpenseReason,
  cashMovementInputSchema,
  closeShiftSchema,
  countShiftSchema,
  CREDIT_PAID_REASON,
  newId,
  openShiftSchema,
  type CashMovement,
  type CountResult,
  type Shift,
  type ShiftReport,
} from '@tably/domain';
import {
  checkDebtPayment,
  countOutcome,
  drawerTotals,
  shiftReport,
  shiftView,
  type CashMovementRecord,
  type EventActor,
  type OrderState,
  type PaymentRecord,
  type ShiftState,
} from '@tably/pos-core';
import { and, asc, between, eq, gte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import { eventTime, OCCURRED_AT_HEADER } from './event-time';
import { assertCompared, assertDrawerHere } from './holds';
import { moneyOf, orderOf } from './money';
import { parse } from './parse';
import { authoriseQueued } from './refused-approvals';
import type { Store } from './store';

const { liveShifts, liveCashMovements, livePayments, liveOrders } = schema;

const idParam = z.object({ id: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });

const shiftClosed = () => new RelayError(409, 'SHIFT_CLOSED', 'This shift is closed');
/** Cash refused after the blind count: the drawer's cash is fixed until the shift closes. */
export const drawerCounted = () =>
  new RelayError(
    409,
    'DRAWER_COUNTED',
    'The drawer has been counted: close the shift before moving cash',
  );

export async function loadShift(db: RelayDb, id: string): Promise<ShiftState | null> {
  const [row] = await db.select().from(liveShifts).where(eq(liveShifts.id, id));
  return row ? (row.data as ShiftState) : null;
}

export async function openShiftOf(db: RelayDb): Promise<ShiftState | null> {
  const [row] = await db.select().from(liveShifts).where(eq(liveShifts.status, 'open'));
  return row ? (row.data as ShiftState) : null;
}

export async function saveShift(db: RelayDb, shift: ShiftState): Promise<void> {
  await db
    .update(liveShifts)
    .set({ status: shift.status, data: shift, updatedAt: new Date() })
    .where(eq(liveShifts.id, shift.id));
}

/**
 * The open drawer a payment or refund joins (as in the cloud): cash needs one that is not counted yet;
 * card joins it when there is one.
 */
export async function drawerFor(
  db: RelayDb,
  method: PaymentRecord['method'],
): Promise<string | null> {
  const shift = await openShiftOf(db);
  if (!shift && method === 'cash')
    throw new RelayError(
      409,
      'NO_OPEN_SHIFT',
      'Open the cash drawer (start a shift) before taking cash',
    );
  if (shift?.countedAt && method === 'cash') throw drawerCounted();
  return shift?.id ?? null;
}

/** The drawer's cash so far: expected = float + cash taken - cash refunded + in - out. */
export async function drawerCash(db: RelayDb, shift: ShiftState) {
  const cash = await db
    .select({
      kind: livePayments.kind,
      amountMinor: livePayments.amountMinor,
      tipMinor: livePayments.tipMinor,
    })
    .from(livePayments)
    .where(and(eq(livePayments.shiftId, shift.id), eq(livePayments.method, 'cash')));
  const rows = await db
    .select({ data: liveCashMovements.data })
    .from(liveCashMovements)
    .where(eq(liveCashMovements.shiftId, shift.id))
    .orderBy(asc(liveCashMovements.createdAt), asc(liveCashMovements.id));
  const moves = rows.map((r) => r.data as CashMovement);
  return { moves, ...drawerTotals(shift.openingFloatMinor, cash, moves) };
}

export async function shiftDto(db: RelayDb, shift: ShiftState, reveal = false): Promise<Shift> {
  const { moves, ...cash } = await drawerCash(db, shift);
  const { openedByMembershipId: _m, ...facts } = shift;
  return shiftView(facts, cash, moves, reveal);
}

/** Cash drawer routes on the Relay (plan §7): the cloud's paths, rules and errors, on SQLite. */
export function registerDrawerRoutes(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  const nameOf = (mid: string) =>
    auth.venue().snapshot.staff.find((m) => m.membershipId === mid)?.displayName ?? 'Staff';
  const tableName = (id: string) =>
    auth.venue().snapshot.tables.find((t) => t.id === id)?.name ?? null;
  const actor = (c: StaffClaims): EventActor => ({
    membershipId: c.mid,
    name: nameOf(c.mid),
    deviceId: c.did,
    hqAt: c.hq ?? null,
  });
  const here = (locationId: string) => {
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
  };
  const findShift = async (db: RelayDb, id: string) => {
    const shift = await loadShift(db, id);
    if (!shift) await assertDrawerHere(db, id);
    if (!shift) throw new RelayError(404, 'NOT_FOUND', 'Shift not found');
    return shift;
  };
  const outsideTolerance = (s: ShiftState) =>
    Math.abs(s.differenceMinor ?? 0) > CASH_TOLERANCE_MINOR;

  /** X report while open, Z report once closed. */
  async function report(db: RelayDb, shift: ShiftState): Promise<ShiftReport> {
    const { snapshot } = auth.venue();
    const from = shift.openedAt;
    const to = shift.closedAt ?? new Date().toISOString();
    // Bills paid during the shift (ISO times compare as text).
    const paidRows = await db
      .select({ data: liveOrders.data })
      .from(liveOrders)
      .where(
        and(
          eq(liveOrders.status, 'paid'),
          sql`json_extract(${liveOrders.data}, '$.closedAt') between ${from} and ${to}`,
        ),
      );
    const paidStates = paidRows.map((r) => r.data as OrderState);
    const money = await moneyOf(
      db,
      paidStates.map((o) => o.id),
    );
    const paid = paidStates.map((o) => orderOf(o, tableName, money.get(o.id)));
    const taken = await db
      .select({ data: livePayments.data, lines: livePayments.lines })
      .from(livePayments)
      .where(between(livePayments.createdAt, new Date(from), new Date(to)));
    // Lines voided during the shift: on orders changed since it opened.
    const touched = await db
      .select({ data: liveOrders.data })
      .from(liveOrders)
      .where(gte(liveOrders.updatedAt, new Date(from)));
    const voids = touched
      .flatMap((r) => (r.data as OrderState).lines)
      .filter((l) => l.status === 'void' && l.voidedAt && l.voidedAt >= from && l.voidedAt <= to)
      .sort((a, b) => a.voidedAt!.localeCompare(b.voidedAt!));
    return shiftReport({
      shift: await shiftDto(db, shift, true),
      businessName: snapshot.business.name,
      locationName: snapshot.location.name,
      timezone: snapshot.location.timezone,
      from,
      to,
      paid,
      money: taken.map((t) => t.data as PaymentRecord),
      refundParts: taken.flatMap(
        (t) => (t.lines as { netMinor: number; taxMinor: number; discountMinor?: number }[]) ?? [],
      ),
      voids,
    });
  }

  app.get('/api/v1/locations/:locationId/shift', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    return store.read(async (db) => {
      const shift = await openShiftOf(db);
      return { shift: shift ? await shiftDto(db, shift) : null };
    });
  });

  app.get('/api/v1/locations/:locationId/expense-categories', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    return { categories: auth.venue().snapshot.expenseCategories ?? [] };
  });

  app.get('/api/v1/shifts/:id', async (req) => {
    await auth.pos(req);
    const { id } = parse(idParam, req.params);
    return store.read(async (db) => shiftDto(db, await findShift(db, id)));
  });

  app.post('/api/v1/locations/:locationId/shifts', async (req, reply) => {
    const claims = await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const b = parse(openShiftSchema, req.body);
    const { identity } = auth.venue();
    const shift = await store.write(identity, async (w) => {
      if (await openShiftOf(w.db))
        throw new RelayError(409, 'SHIFT_OPEN', 'A drawer is already open here: close it first');
      const now = new Date();
      const state: ShiftState = {
        id: newId(),
        locationId: identity.locationId,
        drawerName: b.drawerName ?? 'Drawer 1',
        status: 'open',
        openingFloatMinor: b.openingFloatMinor,
        openedByMembershipId: claims.mid,
        openedByName: nameOf(claims.mid),
        openedAt: now.toISOString(),
        countedAt: null,
        countedByName: null,
        expectedMinor: null,
        countedMinor: null,
        differenceMinor: null,
        countDetail: null,
        closedByName: null,
        closeApprovedByName: null,
        closedAt: null,
      };
      await w.db
        .insert(liveShifts)
        .values({ id: state.id, status: 'open', data: state, openedAt: now, updatedAt: now });
      w.emit({ type: 'shift.opened', occurredAt: state.openedAt, by: actor(claims), shift: state });
      return shiftDto(w.db, state);
    });
    return reply.code(201).send(shift);
  });

  app.post('/api/v1/shifts/:id/cash', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(cashMovementInputSchema, req.body);
    if (b.customerId) auth.takesPayments(claims);
    // Taking cash out needs a manager (checked before the change: the PIN check takes its own turn).
    const approver =
      b.kind === 'out'
        ? await authoriseQueued(
            { auth, store },
            req,
            claims,
            'shifts:manage',
            b.approval,
            async () => ({
              kind: 'cash_out',
              orderId: null,
              orderNumber: null,
              tableName: null,
              amountMinor: b.amountMinor,
              what: b.accountId
                ? cashExpenseReason(
                    auth.venue().snapshot.expenseCategories?.find((c) => c.id === b.accountId)
                      ?.name ?? 'archived category',
                    b.reason,
                  )
                : b.reason,
              reason: b.reason,
            }),
          )
        : null;
    const approvedBy = approver?.name ?? null;
    return store.write(auth.venue().identity, async (w) => {
      const shift = await findShift(w.db, id);
      if (b.id) {
        const [same] = await w.db
          .select()
          .from(liveCashMovements)
          .where(eq(liveCashMovements.id, b.id));
        if (same) {
          if (
            same.shiftId === shift.id &&
            same.kind === b.kind &&
            same.amountMinor === b.amountMinor
          )
            return shiftDto(w.db, shift);
          throw new RelayError(409, 'CASH_EXISTS', 'This was already used for other cash');
        }
      }
      if (shift.status !== 'open') throw shiftClosed();
      if (shift.countedAt) throw drawerCounted();
      const category = b.accountId
        ? auth.venue().snapshot.expenseCategories?.find((c) => c.id === b.accountId)
        : undefined;
      // An expense recorded offline keeps its category even if HQ archived it since (the cloud puts it right).
      const queued = req.headers[OCCURRED_AT_HEADER] !== undefined;
      if (b.accountId && !category && !queued)
        throw new RelayError(400, 'NOT_AN_EXPENSE_ACCOUNT', 'Choose an expense category in use');
      if (b.customerId) {
        const { customers } = auth.hq;
        const { name } = customers.known(b.customerId);
        customers.assertNotOwn(b.customerId, [claims.mid], 'takes a payment for');
        const credit = await customers.credit(w.db, b.customerId, auth.venue().snapshot.location);
        const shown = !credit?.staff || claims.perms.includes('customers:manage');
        checkDebtPayment(b.amountMinor, credit?.owedMinor ?? 0, name, shown);
      }
      const now = await drawerCash(w.db, shift);
      if (b.kind === 'out' && b.amountMinor > now.expectedMinor)
        throw new RelayError(409, 'NOT_ENOUGH_CASH', 'There is not that much cash in the drawer');
      // Cash a tablet moved while it was cut off left the drawer then (never before the drawer was opened).
      const time = eventTime(req);
      const createdAt = new Date(Math.max(time.at.getTime(), Date.parse(shift.openedAt)));
      const movement: CashMovementRecord = {
        id: b.id ?? newId(),
        kind: b.kind,
        amountMinor: b.amountMinor,
        reason: b.accountId
          ? cashExpenseReason(category?.name ?? 'archived category', b.reason)
          : b.customerId
            ? CREDIT_PAID_REASON
            : b.reason,
        createdByName: nameOf(claims.mid),
        approvedByName: approvedBy,
        createdAt: createdAt.toISOString(),
      };
      await w.db.insert(liveCashMovements).values({
        id: movement.id,
        shiftId: shift.id,
        kind: movement.kind,
        amountMinor: movement.amountMinor,
        data: movement,
        createdAt,
      });
      w.emit({
        type: 'cash.moved',
        occurredAt: movement.createdAt,
        receivedAt: time.receivedAt.toISOString(),
        by: actor(claims),
        approvedBy: approver,
        shift,
        movement,
        ...(b.accountId ? { expense: { accountId: b.accountId, note: b.reason || null } } : {}),
        ...(b.customerId ? { credit: { customerId: b.customerId } } : {}),
      });
      return shiftDto(w.db, shift);
    });
  });

  app.post('/api/v1/shifts/:id/count', async (req): Promise<CountResult> => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(countShiftSchema, req.body);
    // The counter has seen the expected cash after a count: counting again needs a manager.
    const recount = await store.read(async (db) => {
      const shift = await findShift(db, id);
      if (shift.status !== 'open') throw shiftClosed();
      return shift.countedAt !== null;
    });
    const approver = recount ? await auth.authorise(claims, 'shifts:manage', b.approval) : null;
    const approvedBy = approver?.name ?? null;
    return store.write(auth.venue().identity, async (w) => {
      const shift = await findShift(w.db, id);
      if (shift.status !== 'open') throw shiftClosed();
      if (shift.countedAt && !recount)
        throw new RelayError(409, 'COUNT_CHANGED', 'Someone else just counted this drawer');
      const result = countOutcome((await drawerCash(w.db, shift)).expectedMinor, b.count);
      const who = nameOf(claims.mid);
      Object.assign(shift, {
        countedAt: new Date().toISOString(),
        countedByName: approvedBy ? `${who} (recount approved by ${approvedBy})` : who,
        expectedMinor: result.expectedMinor,
        countedMinor: result.countedMinor,
        differenceMinor: result.differenceMinor,
        countDetail: b.count,
      });
      await saveShift(w.db, shift);
      w.emit({
        type: 'shift.counted',
        occurredAt: shift.countedAt!,
        by: actor(claims),
        approvedBy: approver,
        shift,
      });
      return result;
    });
  });

  app.post('/api/v1/shifts/:id/close', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(closeShiftSchema, req.body ?? {});
    const counted = (shift: ShiftState) => {
      if (shift.status !== 'open') throw shiftClosed();
      if (!shift.countedAt)
        throw new RelayError(409, 'NOT_COUNTED', 'Count the drawer before closing');
      return shift;
    };
    const preview = await store.read(async (db) => counted(await findShift(db, id)));
    const approver = outsideTolerance(preview)
      ? await auth.authorise(claims, 'shifts:manage', b.approval)
      : null;
    const approvedBy = approver?.name ?? null;
    return store.write(auth.venue().identity, async (w) => {
      const shift = counted(await findShift(w.db, id));
      // No cash moves after the count, so the drawer must still hold what was expected then.
      if ((await drawerCash(w.db, shift)).expectedMinor !== shift.expectedMinor)
        throw new RelayError(
          409,
          'COUNT_CHANGED',
          'The drawer changed after the count. Count again.',
        );
      // A recount may have happened since the preview: confirm the approval still covers it.
      if (outsideTolerance(shift) && approvedBy === null && !claims.perms.includes('shifts:manage'))
        throw new RelayError(409, 'COUNT_CHANGED', 'The count changed. Close again.');
      Object.assign(shift, {
        status: 'closed',
        closedAt: new Date().toISOString(),
        closedByName: nameOf(claims.mid),
        closeApprovedByName: approvedBy,
      });
      await saveShift(w.db, shift);
      w.emit({
        type: 'shift.closed',
        occurredAt: shift.closedAt!,
        by: actor(claims),
        approvedBy: approver,
        shift,
      });
      return { shift: await shiftDto(w.db, shift), report: await report(w.db, shift) };
    });
  });

  app.get('/api/v1/shifts/:id/report', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    return store.read(async (db) => {
      const shift = await findShift(db, id);
      // Blind count: before the drawer is counted, only a manager may see its cash.
      if (shift.status === 'open' && !shift.countedAt && !claims.perms.includes('shifts:manage'))
        throw new RelayError(
          403,
          'MISSING_PERMISSION',
          'Only a manager can run an X report before the drawer is counted',
        );
      if (shift.closedAt) await assertCompared(db, shift.closedAt);
      return report(db, shift);
    });
  });
}
