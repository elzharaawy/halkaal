import { divRoundHalfEven } from './quantity';

/**
 * A line of a bill typed by hand (docs/phase-8-plan.md §4.2), in whole cents, half a cent to the even one:
 * gross = quantity × unit price, net = gross − discount, tax = net × rate, total = net + tax. The one place that works
 * a line out: the form shows it, the API saves it.
 */

export const MAX_BILL_LINES = 100;
export const MAX_BILL_UNIT_PRICE_MINOR = 1_000_000_000;
/** A supplier who works tax out on the whole invoice may be this many cents away from a line's own tax. */
export const MAX_TAX_ADJUST_MINOR = 5;

export interface BillLineAmounts {
  /** Three decimals: 1.5 = 1_500. */
  qtyMilli: number;
  unitPriceMinor: number;
  /** The discount as typed: a share of the gross or an amount; at most one of them. */
  discountPpm?: number | null;
  discountMinor?: number | null;
  taxRatePpm: number;
  /** The tax as the supplier printed it, when it is not what the rate gives. */
  taxMinor?: number | null;
}

export type BillLineProblem = 'DISCOUNT_TOO_BIG' | 'TAX_TOO_FAR';
export const BILL_LINE_PROBLEM: Record<BillLineProblem, string> = {
  DISCOUNT_TOO_BIG: 'The discount is more than the line is worth',
  TAX_TOO_FAR: `The tax may be changed by up to ${MAX_TAX_ADJUST_MINOR} cents. Check the tax %`,
};

export interface WorkedBillLine {
  grossMinor: number;
  discountMinor: number;
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
  problem: BillLineProblem | null;
}

const share = (minor: number, ppm: number) =>
  Number(divRoundHalfEven(BigInt(minor) * BigInt(ppm), 1_000_000n));

export function workOutBillLine(line: BillLineAmounts): WorkedBillLine {
  const grossMinor = Number(
    divRoundHalfEven(BigInt(line.unitPriceMinor) * BigInt(line.qtyMilli), 1000n),
  );
  const discountMinor =
    line.discountPpm != null ? share(grossMinor, line.discountPpm) : (line.discountMinor ?? 0);
  const netMinor = grossMinor - discountMinor;
  const worked = netMinor > 0 ? share(netMinor, line.taxRatePpm) : 0;
  const taxMinor = line.taxMinor ?? worked;
  return {
    grossMinor,
    discountMinor,
    netMinor,
    taxMinor,
    totalMinor: netMinor + taxMinor,
    problem:
      discountMinor > grossMinor
        ? 'DISCOUNT_TOO_BIG'
        : taxMinor < 0 || Math.abs(taxMinor - worked) > MAX_TAX_ADJUST_MINOR
          ? 'TAX_TOO_FAR'
          : null,
  };
}

/** The bill: its lines added up, and the first line's problem if one has any. */
export function billTotals(lines: readonly BillLineAmounts[]) {
  const worked = lines.map(workOutBillLine);
  const sum = (key: 'grossMinor' | 'discountMinor' | 'taxMinor' | 'totalMinor') =>
    worked.reduce((n, l) => n + l[key], 0);
  return {
    grossMinor: sum('grossMinor'),
    discountMinor: sum('discountMinor'),
    taxMinor: sum('taxMinor'),
    totalMinor: sum('totalMinor'),
    problem: worked.find((l) => l.problem)?.problem ?? null,
  };
}
