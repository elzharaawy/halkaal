import {
  chargedQuantity,
  computeTax,
  type Order,
  type OrderLine,
  type Payment,
} from '@tably/domain';
import { discountsOf, type LineDiscount } from './discounts';

/** Computed fields of a line (tax and refunds); the rest is stored as it is. */
type LineComputed =
  | 'netMinor'
  | 'taxMinor'
  | 'grossMinor'
  | 'refundedQuantity'
  | 'discountMinor'
  | 'billDiscountMinor';
export type LineRecord = Omit<OrderLine, LineComputed>;

/** Computed fields of an order; the rest is stored on the order row. */
type OrderComputed =
  | 'tableName'
  | 'lines'
  | 'subtotalMinor'
  | 'discountMinor'
  | 'taxMinor'
  | 'totalMinor'
  | 'pendingCount'
  | 'payments'
  | 'paidMinor'
  | 'tipsMinor'
  | 'refundedMinor'
  | 'refundedTipsMinor'
  | 'balanceMinor';
export type OrderRecord = Omit<Order, OrderComputed | 'customerName'>;

/**
 * A stored line with its tax worked out on what is charged for, after its discounts (per line, half-even, net + tax =
 * gross to the cent).
 */
export function buildLine(
  line: LineRecord,
  refundedQuantity = 0,
  { itemMinor, billMinor }: LineDiscount = { itemMinor: 0, billMinor: 0 },
): OrderLine {
  const discountMinor = itemMinor + billMinor;
  const t = computeTax(
    line.unitPriceMinor * chargedQuantity(line) - discountMinor,
    line.taxRatePpm,
  );
  return {
    ...line,
    netMinor: t.netMinor,
    taxMinor: t.taxMinor,
    grossMinor: t.grossMinor,
    discountMinor,
    billDiscountMinor: billMinor,
    refundedQuantity,
  };
}

/**
 * The order as the POS sees it: lines with tax, totals over the lines that are not void, money paid
 * (refunds are their own records), tips, and what is left to pay. Storage-agnostic: the API builds it from
 * Postgres rows, the Relay from SQLite.
 */
export function buildOrder(input: {
  order: OrderRecord;
  lines: readonly LineRecord[];
  payments: readonly Payment[];
  /** Quantity refunded so far, per line id. */
  refundedQuantity?: ReadonlyMap<string, number>;
  tableName?: string | null;
  customerName?: string | null;
}): Order {
  const off = discountsOf(input.lines, input.order.discount);
  const lines = input.lines.map((l) =>
    buildLine(l, input.refundedQuantity?.get(l.id) ?? 0, off.get(l.id)),
  );
  const live = lines.filter((l) => l.status !== 'void');
  const net = live.reduce((s, l) => s + l.netMinor, 0);
  const tax = live.reduce((s, l) => s + l.taxMinor, 0);
  const paid = input.payments.filter((p) => p.kind === 'payment');
  const given = input.payments.filter((p) => p.kind === 'refund');
  const paidMinor = paid.reduce((s, p) => s + p.amountMinor, 0);
  return {
    ...input.order,
    tableName: input.order.tableId ? (input.tableName ?? null) : null,
    customerName: input.order.customerId ? (input.customerName ?? null) : null,
    lines,
    subtotalMinor: net,
    discountMinor: live.reduce((s, l) => s + (l.discountMinor ?? 0), 0),
    taxMinor: tax,
    totalMinor: net + tax,
    pendingCount: lines.filter((l) => l.status === 'pending').length,
    payments: [...input.payments],
    paidMinor,
    tipsMinor: paid.reduce((s, p) => s + p.tipMinor, 0),
    refundedMinor: given.reduce((s, p) => s + p.amountMinor, 0),
    refundedTipsMinor: given.reduce((s, p) => s + p.tipMinor, 0),
    balanceMinor: net + tax - paidMinor,
  };
}
