import { schema } from '@tably/db/pg';
import {
  PAYMENT_CHECK_DAYS,
  paymentCheckState,
  type DrawerDay,
  type PaymentCheck,
  type PaymentMethod,
  type PaymentToCheck,
} from '@tably/domain';
import { checkNewOrderDrawer, drawerDay } from '@tably/pos-core';
import { and, asc, eq, gte, inArray, notExists, sql } from 'drizzle-orm';
import type { Tx } from '../db';

const { diningTables, locations, memberships, orders, paymentChecks, payments, shifts } = schema;

/** The open drawer of a location, with the trading day it belongs to. */
export async function openDrawerOf(tx: Tx, locationId: string): Promise<DrawerDay | null> {
  const [row] = await tx
    .select({
      openedAt: shifts.openedAt,
      timezone: locations.timezone,
      dayRolloverHour: locations.dayRolloverHour,
    })
    .from(shifts)
    .innerJoin(locations, eq(locations.id, shifts.locationId))
    .where(and(eq(shifts.locationId, locationId), eq(shifts.status, 'open')));
  return row ? drawerDay(row.openedAt.toISOString(), row) : null;
}

/** Every way a new bill starts calls it: none does while the drawer of an earlier trading day is open (409 `OLD_SHIFT_OPEN`). */
export async function assertNewOrders(tx: Tx, locationId: string, now: Date): Promise<void> {
  checkNewOrderDrawer(await openDrawerOf(tx, locationId), now);
}

/** What was said about these payments, by payment. */
export async function checksOf(
  tx: Tx,
  paymentIds: readonly string[],
): Promise<Map<string, PaymentCheck[]>> {
  const by = new Map<string, PaymentCheck[]>();
  if (paymentIds.length === 0) return by;
  const rows = await tx
    .select()
    .from(paymentChecks)
    .where(inArray(paymentChecks.paymentId, [...paymentIds]))
    .orderBy(asc(paymentChecks.checkedAt), asc(paymentChecks.id));
  for (const r of rows)
    by.set(r.paymentId, [
      ...(by.get(r.paymentId) ?? []),
      { outcome: r.outcome, note: r.note, byName: r.byName, at: r.checkedAt.toISOString() },
    ]);
  return by;
}

/** Payments taken in the last weeks that nobody has confirmed. */
export const unsettled = (tx: Tx, locationId: string) =>
  and(
    eq(payments.locationId, locationId),
    sql`${payments.toCheck}`,
    gte(payments.createdAt, new Date(Date.now() - PAYMENT_CHECK_DAYS * 86_400_000)),
    notExists(
      tx
        .select({ one: sql`1` })
        .from(paymentChecks)
        .where(
          and(eq(paymentChecks.paymentId, payments.id), eq(paymentChecks.outcome, 'confirmed')),
        ),
    ),
  );

export async function countToCheck(tx: Tx, locationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<string>`count(*)` })
    .from(payments)
    .where(unsettled(tx, locationId));
  return Number(row?.n ?? 0);
}

export async function listToCheck(
  tx: Tx,
  locationId: string,
  /** The user who asks. */
  me: string,
): Promise<PaymentToCheck[]> {
  const rows = await tx
    .select({
      p: payments,
      orderNumber: orders.orderNumber,
      tableName: diningTables.name,
      orderType: orders.type,
      userId: memberships.userId,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .innerJoin(memberships, eq(memberships.id, payments.takenByMembershipId))
    .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
    .where(unsettled(tx, locationId))
    .orderBy(asc(payments.createdAt), asc(payments.id))
    .limit(500);
  const checks = await checksOf(
    tx,
    rows.map((r) => r.p.id),
  );
  return rows.map(({ p, orderNumber, tableName, orderType, userId }) => ({
    id: p.id,
    orderId: p.orderId,
    orderNumber,
    tableName,
    orderType: orderType as PaymentToCheck['orderType'],
    method: p.method as PaymentMethod,
    amountMinor: p.amountMinor,
    tipMinor: p.tipMinor,
    reference: p.reference,
    label: p.label,
    takenByName: p.takenByName,
    own: userId === me,
    createdAt: p.createdAt.toISOString(),
    check: paymentCheckState(true, checks.get(p.id) ?? [])!,
  }));
}

/** Two people checking one payment queue here: payments themselves are never locked for a change, as they have none. */
export const lockPaymentCheck = (tx: Tx, paymentId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`payment-check:${paymentId}`}, 0))`,
  );
