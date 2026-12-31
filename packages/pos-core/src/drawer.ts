import {
  CASH_TOLERANCE_MINOR,
  computeTax,
  countTotal,
  type CashMovement,
  type DrawerCount,
  type Order,
  type Shift,
  type ShiftReport,
} from '@tably/domain';
import { compsOf } from './comps';
import { discountRows } from './discounts';
import type { ShiftState } from './events';
import { salesTotals, type ReportMoney } from './sales';

export interface DrawerTotals {
  readonly cashSalesMinor: number;
  readonly cashTipsMinor: number;
  readonly cashRefundsMinor: number;
  readonly paidInMinor: number;
  readonly paidOutMinor: number;
  /** float + cash sales + cash tips - cash refunds + paid in - paid out. */
  readonly expectedMinor: number;
}

/** What the drawer should hold, from its float, the cash payments/refunds on it and cash in/out. */
export function drawerTotals(
  openingFloatMinor: number,
  cash: readonly { kind: 'payment' | 'refund'; amountMinor: number; tipMinor: number }[],
  movements: readonly { kind: 'in' | 'out'; amountMinor: number }[],
): DrawerTotals {
  const taken = cash.filter((c) => c.kind === 'payment');
  const cashSalesMinor = taken.reduce((s, c) => s + c.amountMinor, 0);
  const cashTipsMinor = taken.reduce((s, c) => s + c.tipMinor, 0);
  const cashRefundsMinor = cash
    .filter((c) => c.kind === 'refund')
    .reduce((s, c) => s + c.amountMinor + c.tipMinor, 0);
  const paidInMinor = movements
    .filter((m) => m.kind === 'in')
    .reduce((s, m) => s + m.amountMinor, 0);
  const paidOutMinor = movements
    .filter((m) => m.kind === 'out')
    .reduce((s, m) => s + m.amountMinor, 0);
  return {
    cashSalesMinor,
    cashTipsMinor,
    cashRefundsMinor,
    paidInMinor,
    paidOutMinor,
    expectedMinor:
      openingFloatMinor +
      cashSalesMinor +
      cashTipsMinor -
      cashRefundsMinor +
      paidInMinor -
      paidOutMinor,
  };
}

/** A blind count against what was expected: the difference, and whether a manager must confirm. */
export function countOutcome(expectedMinor: number, count: DrawerCount) {
  const countedMinor = countTotal(count);
  const differenceMinor = countedMinor - expectedMinor;
  return {
    countedMinor,
    expectedMinor,
    differenceMinor,
    needsApproval: Math.abs(differenceMinor) > CASH_TOLERANCE_MINOR,
  };
}

/** A shift as stored (the event's `ShiftState`, without who opened it by id). */
export type ShiftFacts = Omit<ShiftState, 'openedByMembershipId'>;

/**
 * The shift as the POS sees it. Blind count: while it is open and not yet counted, the expected cash and
 * the cash takings it is made of are null (`reveal` is for a manager's X report). Once counted, it keeps
 * what was expected at the count (no cash moves after it).
 */
export function shiftView(
  shift: ShiftFacts,
  cash: DrawerTotals,
  movements: readonly CashMovement[],
  reveal = false,
): Shift {
  const blind = shift.status === 'open' && shift.countedAt === null && !reveal;
  const hidden = (n: number) => (blind ? null : n);
  return {
    id: shift.id,
    locationId: shift.locationId,
    drawerName: shift.drawerName,
    status: shift.status,
    openedAt: shift.openedAt,
    openedByName: shift.openedByName,
    openingFloatMinor: shift.openingFloatMinor,
    cashSalesMinor: hidden(cash.cashSalesMinor),
    cashTipsMinor: hidden(cash.cashTipsMinor),
    cashRefundsMinor: hidden(cash.cashRefundsMinor),
    paidInMinor: cash.paidInMinor,
    paidOutMinor: cash.paidOutMinor,
    movements: [...movements],
    expectedMinor: hidden(shift.expectedMinor ?? cash.expectedMinor),
    countedAt: shift.countedAt,
    countedByName: shift.countedByName,
    countedMinor: shift.countedMinor,
    countDetail: shift.countDetail,
    differenceMinor: shift.differenceMinor,
    closedAt: shift.closedAt,
    closedByName: shift.closedByName,
    closeApprovedByName: shift.closeApprovedByName,
  };
}

/** A line voided during the shift. */
export interface ReportVoid {
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly taxRatePpm: number;
  readonly voidReason: string | null;
  readonly voidApprovedByName: string | null;
  readonly voidAskedByName?: string | null | undefined;
}

/**
 * X report (open shift) or Z report (closed): bills paid during the shift (net, tax per rate, gross),
 * tips, payments and refunds by method, and voids. The caller picks what happened between `from` and
 * `to`; this only adds it up, so the cloud and the Relay print the same report.
 */
export function shiftReport(input: {
  shift: Shift;
  businessName: string;
  locationName: string;
  timezone: string;
  from: string;
  to: string;
  paid: readonly Order[];
  money: readonly ReportMoney[];
  /** Net, tax and discount given back by the refunds in `money`. */
  refundParts: readonly { netMinor: number; taxMinor: number; discountMinor?: number }[];
  voids: readonly ReportVoid[];
}): ShiftReport {
  const voids = input.voids.map((l) => ({
    name: l.name,
    quantity: l.quantity,
    amountMinor: computeTax(l.unitPriceMinor * l.quantity, l.taxRatePpm).grossMinor,
    reason: l.voidReason,
    approvedByName: l.voidApprovedByName,
    askedByName: l.voidAskedByName ?? null,
  }));
  const comps = input.paid.flatMap((o) => compsOf(o.lines));
  return {
    kind: input.shift.status === 'closed' ? 'Z' : 'X',
    businessName: input.businessName,
    locationName: input.locationName,
    timezone: input.timezone,
    from: input.from,
    to: input.to,
    shift: input.shift,
    // A bill given free is no sale.
    ...salesTotals({ ...input, paid: input.paid.filter((o) => o.totalMinor > 0) }),
    voids: {
      count: voids.length,
      amountMinor: voids.reduce((s, v) => s + v.amountMinor, 0),
      lines: voids,
    },
    discounts: input.paid.flatMap((o) =>
      discountRows(o).map((d) => ({
        name: d.label,
        item: d.line?.name ?? null,
        amountMinor: d.amountMinor,
        byName: d.given.byName,
        approvedByName: d.given.approvedByName,
      })),
    ),
    comps: {
      count: comps.length,
      amountMinor: comps.reduce((s, c) => s + c.amountMinor, 0),
      lines: comps.map(({ name, quantity, amountMinor, reason, approvedByName }) => ({
        name,
        quantity,
        amountMinor,
        reason,
        approvedByName,
      })),
    },
  };
}
