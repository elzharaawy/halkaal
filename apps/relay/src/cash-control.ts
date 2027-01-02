import { schema } from '@tably/db/sqlite';
import {
  cashierQuerySchema,
  checkPaymentSchema,
  PAYMENT_CHECK_DAYS,
  paymentCheckState,
  type CashierScreen,
  type DrawerDay,
  type PaymentCheckState,
  type PaymentsToCheck,
  type PaymentToCheck,
  type Permission,
} from '@tably/domain';
import {
  cashierScreen,
  checkNewOrderDrawer,
  checkPaymentCheck,
  drawerDay,
  type DayPlace,
  type OrderState,
  type PaymentCheckRecord,
  type PaymentRecord,
} from '@tably/pos-core';
import { and, asc, eq, gte, notExists, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import { openShiftOf, shiftDto } from './drawer-routes';
import { assertNotHeld } from './holds';
import { checksOf, moneyOf, orderOf } from './money';
import { parse } from './parse';
import type { Store } from './store';

const { liveOrders, livePaymentChecks, livePayments } = schema;

const idParam = z.object({ id: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });

/** The open drawer, with the trading day it belongs to. */
export async function openDrawerOf(db: RelayDb, place: DayPlace): Promise<DrawerDay | null> {
  const shift = await openShiftOf(db);
  return shift ? drawerDay(shift.openedAt, place) : null;
}

/** Every way a new bill starts here calls it: none does while the drawer of an earlier trading day is open. */
export async function assertNewOrders(db: RelayDb, place: DayPlace, now: Date): Promise<void> {
  checkNewOrderDrawer(await openDrawerOf(db, place), now);
}

/** Payments taken in the last weeks that nobody has confirmed. */
const unsettled = (db: RelayDb) =>
  and(
    eq(livePayments.kind, 'payment'),
    gte(livePayments.createdAt, new Date(Date.now() - PAYMENT_CHECK_DAYS * 86_400_000)),
    sql`json_extract(${livePayments.data}, '$.toCheck') = 1`,
    notExists(
      db
        .select({ one: sql`1` })
        .from(livePaymentChecks)
        .where(
          and(
            eq(livePaymentChecks.paymentId, livePayments.id),
            eq(livePaymentChecks.outcome, 'confirmed'),
          ),
        ),
    ),
  );

export async function countToCheck(db: RelayDb): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(livePayments)
    .where(unsettled(db));
  return Number(row?.n ?? 0);
}

/** One said before the Relay took over from the cloud, or said here. */
export const saveCheck = (db: RelayDb, c: PaymentCheckRecord) =>
  db
    .insert(livePaymentChecks)
    .values({
      id: c.id,
      paymentId: c.paymentId,
      orderId: c.orderId,
      outcome: c.outcome,
      data: c,
      checkedAt: new Date(c.at),
    })
    .onConflictDoNothing();

/** The cashier screen and the check of payments on the Relay: the cloud's paths, rules and answers, on SQLite. */
export function registerCashControlRoutes(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  const staff = (mid: string) => auth.venue().snapshot.staff.find((m) => m.membershipId === mid);
  const tableName = (id: string | null) =>
    id ? (auth.venue().snapshot.tables.find((t) => t.id === id)?.name ?? null) : null;
  const here = (locationId: string) => {
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
  };
  const onTill = async (req: FastifyRequest, permission: Permission): Promise<StaffClaims> => {
    const claims = await auth.pos(req);
    if (!claims.perms.includes(permission))
      throw new RelayError(403, 'MISSING_PERMISSION', `Missing permission ${permission}`);
    return claims;
  };
  /** By person: the same one at two places is one person. */
  const own = (claims: StaffClaims, takenBy: string) => {
    const [me, taker] = [staff(claims.mid), staff(takenBy)];
    return takenBy === claims.mid || (!!me && me.userId === taker?.userId);
  };

  app.get('/api/v1/locations/:locationId/cashier', async (req): Promise<CashierScreen> => {
    await onTill(req, 'shifts:cashier');
    here(parse(locationParam, req.params).locationId);
    const { totals } = parse(cashierQuerySchema, req.query);
    const { location } = auth.venue().snapshot;
    return store.read(async (db) => {
      const shift = await openShiftOf(db);
      // The X report's money: everything taken here since the drawer was opened.
      const money = shift
        ? await db
            .select({ data: livePayments.data })
            .from(livePayments)
            .where(gte(livePayments.createdAt, new Date(shift.openedAt)))
        : [];
      const open = (await db.select().from(liveOrders).where(eq(liveOrders.status, 'open'))).map(
        (r) => r.data as OrderState,
      );
      const paid = await moneyOf(
        db,
        open.map((o) => o.id),
      );
      return cashierScreen({
        shift: shift ? await shiftDto(db, shift, true) : null,
        drawer: shift ? drawerDay(shift.openedAt, location) : null,
        now: new Date(),
        money: money.map((m) => m.data as PaymentRecord),
        open: open.map((o) => orderOf(o, tableName, paid.get(o.id))),
        shown: totals === '1',
      });
    });
  });

  app.get(
    '/api/v1/locations/:locationId/payments-to-check',
    async (req): Promise<PaymentsToCheck> => {
      const claims = await onTill(req, 'payments:confirm');
      here(parse(locationParam, req.params).locationId);
      return store.read(async (db) => {
        const rows = await db
          .select({ data: livePayments.data, order: liveOrders.data })
          .from(livePayments)
          .innerJoin(liveOrders, eq(liveOrders.id, livePayments.orderId))
          .where(unsettled(db))
          .orderBy(asc(livePayments.createdAt), asc(livePayments.id))
          .limit(500);
        const checks = await checksOf(
          db,
          rows.map((r) => (r.order as OrderState).id),
        );
        return {
          payments: rows.map((r): PaymentToCheck => {
            const [p, order] = [r.data as PaymentRecord, r.order as OrderState];
            return {
              id: p.id,
              orderId: order.id,
              orderNumber: order.orderNumber,
              tableName: tableName(order.tableId),
              orderType: order.type,
              method: p.method,
              amountMinor: p.amountMinor,
              tipMinor: p.tipMinor,
              reference: p.reference,
              label: p.label,
              takenByName: p.takenByName,
              own: own(claims, p.takenByMembershipId),
              createdAt: p.createdAt,
              check: paymentCheckState(true, checks.get(p.id) ?? [])!,
            };
          }),
          on: auth.venue().snapshot.menu.checkPayments ?? false,
        };
      });
    },
  );

  app.post('/api/v1/payments/:id/check', async (req): Promise<{ check: PaymentCheckState }> => {
    const claims = await onTill(req, 'payments:confirm');
    const { id } = parse(idParam, req.params);
    const b = parse(checkPaymentSchema, req.body);
    return store.write(auth.venue().identity, async (w) => {
      const [row] = await w.db.select().from(livePayments).where(eq(livePayments.id, id));
      if (!row) throw new RelayError(404, 'NOT_FOUND', 'Payment not found');
      await assertNotHeld(w.db, row.orderId);
      const p = row.data as PaymentRecord;
      const state = async () =>
        paymentCheckState(p.toCheck ?? false, (await checksOf(w.db, [row.orderId])).get(id) ?? []);
      const [same] = await w.db
        .select()
        .from(livePaymentChecks)
        .where(eq(livePaymentChecks.id, b.id));
      if (same) {
        if (same.paymentId === id && same.outcome === b.outcome) return { check: (await state())! };
        throw new RelayError(409, 'CHECK_EXISTS', 'That was already sent for another payment');
      }
      checkPaymentCheck(await state(), b.outcome, own(claims, p.takenByMembershipId));
      const check: PaymentCheckRecord = {
        id: b.id,
        paymentId: id,
        orderId: row.orderId,
        outcome: b.outcome,
        note: b.note || null,
        byMembershipId: claims.mid,
        byName: staff(claims.mid)?.displayName ?? 'Staff',
        at: new Date().toISOString(),
      };
      await saveCheck(w.db, check);
      w.emit({
        type: 'payment.checked',
        occurredAt: check.at,
        by: {
          membershipId: claims.mid,
          name: check.byName,
          deviceId: claims.did,
          hqAt: claims.hq ?? null,
        },
        orderId: row.orderId,
        check,
      });
      return { check: (await state())! };
    });
  });
}
