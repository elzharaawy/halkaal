import { CASH_TOLERANCE_MINOR, countTotal, type DrawerCount } from '@tably/domain';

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
