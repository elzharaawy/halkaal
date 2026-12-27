import {
  BILL_LINE_PROBLEM,
  milliToDecimal,
  parseMajor,
  workOutBillLine,
  type BillLineInput,
  type PurchaseOrderStatus,
  type SupplierBill,
  type WorkedBillLine,
} from '@tably/domain';
import type { BadgeTone } from '@tably/ui';

export const PO_LABEL: Record<PurchaseOrderStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  part_received: 'Part received',
  received: 'Received',
  cancelled: 'Cancelled',
};
export const PO_TONE: Record<PurchaseOrderStatus, BadgeTone> = {
  draft: 'neutral',
  sent: 'info',
  part_received: 'warning',
  received: 'success',
  cancelled: 'danger',
};

export const BILL_LABEL: Record<SupplierBill['status'], string> = {
  open: 'Open',
  overdue: 'Overdue',
  paid: 'Paid',
};
export const BILL_TONE: Record<SupplierBill['status'], BadgeTone> = {
  open: 'info',
  overdue: 'danger',
  paid: 'success',
};

export const poNumber = (n: number) => `PO-${String(n).padStart(4, '0')}`;

/** Purchase units from milli: 20_000 -> "20", 2_500 -> "2.5". */
export function unitsText(milli: number): string {
  const d = milliToDecimal(milli);
  return d.includes('.') ? d.replace(/0+$/, '').replace(/\.$/, '') : d;
}

/** Typed purchase units ("20", "2.5") as milli; null when it is not a number with at most 3 decimals. */
export function readUnits(text: string): number | null {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
}

/** "Thu 22 Dec" for a YYYY-MM-DD date (no time zone shifting). */
export function shortDate(date: string | null, withWeekday = true): string {
  if (!date) return '—';
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    ...(withWeekday ? { weekday: 'short' } : {}),
    day: 'numeric',
    month: 'short',
  });
}

/** Percent text for a change in ppm: 81_633 -> "+8.2%". */
export const percentText = (ppm: number) =>
  `${ppm >= 0 ? '+' : '−'}${(Math.abs(ppm) / 10_000).toFixed(1)}%`;

/** 88_750 -> "8.875". */
export const rateText = (ppm: number) => String(ppm / 10_000);

/** A typed percent ("8.875", "10%", blank = 0) as ppm; null when it is not 0 to 100 with at most 4 decimals. */
export function readRate(text: string): number | null {
  const t = text.trim().replace(/%$/, '').trim();
  if (t === '') return 0;
  const m = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(t);
  if (!m) return null;
  const ppm = Number(m[1]) * 10_000 + Number((m[2] ?? '').padEnd(4, '0'));
  return ppm <= 1_000_000 ? ppm : null;
}

/** A line of a bill as it is typed. */
export interface BillLineText {
  description: string;
  accountId: string;
  qty: string;
  price: string;
  /** "10%" or "5.00". */
  discount: string;
  rate: string;
  /** Null until somebody types over the tax worked out for them. */
  tax: string | null;
}

/** What the line comes to, and what the API gets; `problem` says what is still missing or wrong. */
export function readBillLine(
  t: BillLineText,
): { line: BillLineInput; worked: WorkedBillLine; problem: null } | { problem: string } {
  const qtyMilli = readUnits(t.qty);
  if (!qtyMilli) return { problem: 'Enter a quantity, like 4 or 1.5' };
  const unitPriceMinor = parseMajor(t.price);
  if (unitPriceMinor === null) return { problem: 'Enter a unit price, like 12.50' };
  const isShare = t.discount.trim().endsWith('%');
  const discountPpm = isShare ? readRate(t.discount) : null;
  const discountMinor = isShare || !t.discount.trim() ? null : parseMajor(t.discount);
  if (t.discount.trim() && discountPpm === null && discountMinor === null)
    return { problem: 'Enter a discount as 10% or 5.00' };
  const taxRatePpm = readRate(t.rate);
  if (taxRatePpm === null) return { problem: 'Enter a tax %, like 8.875' };
  const taxMinor = t.tax === null ? null : parseMajor(t.tax);
  if (t.tax !== null && taxMinor === null) return { problem: 'Enter the tax, like 3.99' };
  const line = {
    description: t.description.trim(),
    accountId: t.accountId,
    qtyMilli,
    unitPriceMinor,
    discountPpm,
    discountMinor,
    taxRatePpm,
    taxMinor,
  };
  const worked = workOutBillLine(line);
  if (worked.problem) return { problem: BILL_LINE_PROBLEM[worked.problem] };
  return { line, worked, problem: null };
}
