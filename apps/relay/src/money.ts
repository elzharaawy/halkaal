import { schema } from '@tably/db/sqlite';
import { paymentCheckState, type Order, type Payment, type PaymentCheck } from '@tably/domain';
import {
  buildOrder,
  inBillOrder,
  type OrderState,
  type PaymentCheckRecord,
  type RefundedSoFar,
  type PaymentRecord,
  type RefundLineRecord,
} from '@tably/pos-core';
import { asc, inArray } from 'drizzle-orm';
import type { RelayDb } from './db';

const { livePaymentChecks, livePayments } = schema;

/** A payment or refund as the Relay keeps it: the record, and a refund's lines. */
export interface StoredPayment {
  record: PaymentRecord;
  lines: RefundLineRecord[];
  /** What was said about it, where it waits to be checked. */
  checks?: PaymentCheck[];
}

/** What was said about the payments of these orders, by payment, oldest first. */
export async function checksOf(
  db: RelayDb,
  orderIds: readonly string[],
): Promise<Map<string, PaymentCheck[]>> {
  const by = new Map<string, PaymentCheck[]>();
  if (orderIds.length === 0) return by;
  const rows = await db
    .select()
    .from(livePaymentChecks)
    .where(inArray(livePaymentChecks.orderId, [...new Set(orderIds)]))
    .orderBy(asc(livePaymentChecks.checkedAt), asc(livePaymentChecks.id));
  for (const r of rows) {
    const { outcome, note, byName, at } = r.data as PaymentCheckRecord;
    by.set(r.paymentId, [...(by.get(r.paymentId) ?? []), { outcome, note, byName, at }]);
  }
  return by;
}

/** Payments and refunds of these orders, oldest first, by order id. */
export async function moneyOf(
  db: RelayDb,
  orderIds: readonly string[],
): Promise<Map<string, StoredPayment[]>> {
  const byOrder = new Map<string, StoredPayment[]>();
  if (orderIds.length === 0) return byOrder;
  const rows = await db
    .select()
    .from(livePayments)
    .where(inArray(livePayments.orderId, [...new Set(orderIds)]))
    .orderBy(asc(livePayments.createdAt), asc(livePayments.id));
  const checks = await checksOf(
    db,
    rows.filter((r) => (r.data as PaymentRecord).toCheck).map((r) => r.orderId),
  );
  for (const r of rows) {
    const list = byOrder.get(r.orderId) ?? [];
    list.push({
      record: r.data as PaymentRecord,
      lines: (r.lines as RefundLineRecord[] | null) ?? [],
      checks: checks.get(r.id),
    });
    byOrder.set(r.orderId, list);
  }
  return byOrder;
}

/** A customer's name by id, or null once their details were deleted. */
export type CustomerName = (id: string) => string | null;

/** The payment as the POS sees it (the cloud's `Payment`). */
export function paymentDto(
  p: PaymentRecord,
  customerName?: CustomerName,
  checks: readonly PaymentCheck[] = [],
): Payment {
  return {
    id: p.id,
    kind: p.kind,
    method: p.method,
    amountMinor: p.amountMinor,
    tipMinor: p.tipMinor,
    tenderedMinor: p.tenderedMinor,
    changeMinor: p.changeMinor,
    reference: p.reference,
    label: p.label,
    takenByName: p.takenByName,
    reason: p.reason,
    approvedByName: p.approvedByName,
    customerId: p.customerId ?? null,
    customerName: p.customerId ? (customerName?.(p.customerId) ?? null) : null,
    check: paymentCheckState(p.toCheck ?? false, checks),
    createdAt: p.createdAt,
  };
}

/** Net, tax and discount already given back, per order line (for pos-core `planRefund`). */
export function priorRefunds(money: readonly StoredPayment[]): Map<string, RefundedSoFar> {
  const prior = new Map<string, Required<RefundedSoFar>>();
  for (const l of money.flatMap((m) => m.lines)) {
    const p = prior.get(l.orderLineId) ?? { netMinor: 0, taxMinor: 0, discountMinor: 0 };
    prior.set(l.orderLineId, {
      netMinor: p.netMinor + l.netMinor,
      taxMinor: p.taxMinor + l.taxMinor,
      discountMinor: p.discountMinor + (l.discountMinor ?? 0),
    });
  }
  return prior;
}

/** The order as the terminal sees it: the same shape and maths as the cloud (pos-core `buildOrder`). */
export function orderOf(
  state: OrderState,
  tableName: (id: string) => string | null,
  money: readonly StoredPayment[] = [],
  customerName?: CustomerName,
): Order {
  const {
    orgId: _o,
    businessId: _b,
    openedByMembershipId,
    tableArea: _a,
    receiptPrintId: _p,
    lines,
    ...record
  } = state;
  const sorted = inBillOrder(lines);
  const refunded = new Map<string, number>();
  for (const l of money.flatMap((m) => m.lines))
    refunded.set(l.orderLineId, (refunded.get(l.orderLineId) ?? 0) + l.quantity);
  return buildOrder({
    order: {
      ...record,
      billRequestedAt: record.billRequestedAt ?? null,
      discount: record.discount ?? null,
      delivery: record.delivery ?? null,
      customerId: record.customerId ?? null,
      serverMembershipId: record.serverMembershipId ?? openedByMembershipId,
      serverName: record.serverName ?? record.openedByName,
      splitAt: record.splitAt ?? null,
      mergedInto: record.mergedInto ?? null,
      receiptPrintedAt: record.receiptPrintedAt ?? null,
    },
    lines: sorted.map(({ revenueAccountId: _r, createdAt: _c, voidedAt: _v, ...line }) => ({
      ...line,
      comps: line.comps ?? [],
      discount: line.discount ?? null,
      carried: line.carried ?? null,
      voidAskedByName: line.voidAskedByName ?? null,
      kitchen: line.kitchen ?? null,
    })),
    payments: money.map((m) => paymentDto(m.record, customerName, m.checks)),
    refundedQuantity: refunded,
    tableName: state.tableId ? tableName(state.tableId) : null,
    customerName: state.customerId ? (customerName?.(state.customerId) ?? null) : null,
  });
}
