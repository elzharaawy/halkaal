import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * Financial statements (phase 5 slice 6): the profit and loss and the balance sheet, read from the ledger. Amounts are
 * signed as they act on profit (P&L: revenue positive, costs negative) or on the balance sheet's own side; HQ prints a
 * negative in parentheses, in the danger colour.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

export const PNL_COMPARE = ['none', 'previous', 'year'] as const;
export type PnlCompare = (typeof PNL_COMPARE)[number];

export const profitLossQuerySchema = z
  .object({
    from: day,
    to: day,
    /** One location's entries only (each entry has one location). */
    locationId: uuidSchema.optional(),
    /** A second column: the span just before, or the same days a year earlier. */
    compare: z.enum(PNL_COMPARE).default('previous'),
    /** `location`: one column per location (plus entries of the whole business, and the total) instead. */
    by: z.enum(['period', 'location']).default('period'),
  })
  .refine((q) => q.from <= q.to, { message: 'from must not be after to', path: ['from'] });
export type ProfitLossQuery = z.infer<typeof profitLossQuerySchema>;

export const statementRowSchema = z.object({
  key: z.string(),
  label: z.string(),
  code: z.string(),
  accountIds: z.array(uuidSchema),
  amountsMinor: z.array(z.number().int()),
});
export type StatementRowDto = z.infer<typeof statementRowSchema>;

export const statementSectionSchema = z.object({
  key: z.string(),
  label: z.string(),
  rows: z.array(statementRowSchema),
  totalMinor: z.array(z.number().int()),
});
export type StatementSectionDto = z.infer<typeof statementSectionSchema>;

export const statementColumnSchema = z.object({
  key: z.string(),
  label: z.string(),
  from: day.nullable(),
  to: day,
  locationId: uuidSchema.nullable(),
});
export type StatementColumn = z.infer<typeof statementColumnSchema>;

export const profitLossSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  by: z.enum(['period', 'location']),
  locationId: uuidSchema.nullable(),
  columns: z.array(statementColumnSchema),
  sections: z.array(statementSectionSchema),
  revenueMinor: z.array(z.number().int()),
  grossProfitMinor: z.array(z.number().int()),
  operatingProfitMinor: z.array(z.number().int()),
  netProfitMinor: z.array(z.number().int()),
  /** Audit books food cost with full counts only: each venue and the day of its last one by `to`. Null with another method. */
  fullCounts: z.array(z.object({ name: z.string(), day: day.nullable() })).nullable(),
});
export type ProfitLoss = z.infer<typeof profitLossSchema>;

export const balanceSheetQuerySchema = z
  .object({
    asOf: day,
    /** A second date to compare with (an earlier month end, usually). */
    compareTo: day.optional(),
  })
  .refine((q) => !q.compareTo || q.compareTo !== q.asOf, {
    message: 'Compare with another day',
    path: ['compareTo'],
  });

export const balanceSheetSchema = z.object({
  businessId: uuidSchema,
  asOf: day,
  /** First month of the fiscal year (the current-year result counts from its first day). */
  fiscalYearStartMonth: z.number().int(),
  columns: z.array(statementColumnSchema),
  sections: z.array(statementSectionSchema),
  totalAssetsMinor: z.array(z.number().int()),
  totalLiabilitiesMinor: z.array(z.number().int()),
  totalEquityMinor: z.array(z.number().int()),
  liabilitiesAndEquityMinor: z.array(z.number().int()),
  balanced: z.array(z.boolean()),
});
export type BalanceSheetReport = z.infer<typeof balanceSheetSchema>;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parts = (d: string) => ({
  y: Number(d.slice(0, 4)),
  m: Number(d.slice(5, 7)),
  d: Number(d.slice(8, 10)),
});

/** Last day of a month (1-12). */
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** "Nov 2026" for a whole month, "2026" for a whole year, else "Nov 3 – Dec 2, 2026". */
export function spanLabel(from: string, to: string): string {
  const a = parts(from);
  const b = parts(to);
  if (a.d === 1 && a.y === b.y && a.m === b.m && b.d === monthEnd(b.y, b.m))
    return `${MONTHS[a.m - 1]} ${a.y}`;
  if (a.y === b.y && a.m === 1 && a.d === 1 && b.m === 12 && b.d === 31) return String(a.y);
  const short = (p: { m: number; d: number }) => `${MONTHS[p.m - 1]} ${p.d}`;
  return a.y === b.y
    ? `${short(a)} – ${short(b)}, ${b.y}`
    : `${short(a)}, ${a.y} – ${short(b)}, ${b.y}`;
}

/** "30 Nov 2026" style used on balance sheet columns: "Nov 30, 2026". */
export function dayLabel(d: string): string {
  const p = parts(d);
  return `${MONTHS[p.m - 1]} ${p.d}, ${p.y}`;
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
const DAY_MS = 86_400_000;

/** A day some months earlier; the last day of a month stays the last day ("Feb 28" to "Jan 31"). */
function monthsEarlier(d: string, months: number): string {
  const p = parts(d);
  const first = new Date(Date.UTC(p.y, p.m - 1 - months, 1));
  const last = monthEnd(first.getUTCFullYear(), first.getUTCMonth() + 1);
  const day = p.d === monthEnd(p.y, p.m) ? last : Math.min(p.d, last);
  return iso(first.getTime() + (day - 1) * DAY_MS);
}

/**
 * The span to compare with. `year` = the same dates a year earlier. `previous`: a span from the first of a month
 * moves back by the months it touches (November with October, Dec 1-21 with Nov 1-21), so what posts on the first, like
 * rent, is in both; any other span compares with the same number of days just before.
 */
export function compareSpan(
  from: string,
  to: string,
  compare: Exclude<PnlCompare, 'none'>,
): { from: string; to: string } {
  const a = parts(from);
  const b = parts(to);
  if (compare === 'year') return { from: monthsEarlier(from, 12), to: monthsEarlier(to, 12) };
  if (a.d === 1) {
    const months = (b.y - a.y) * 12 + (b.m - a.m) + 1;
    return { from: monthsEarlier(from, months), to: monthsEarlier(to, months) };
  }
  const length = (at(to) - at(from)) / DAY_MS + 1;
  return { from: iso(at(from) - length * DAY_MS), to: iso(at(from) - DAY_MS) };
}

/** The day before (balance sheets "before the year" end there). */
export const dayBefore = (d: string): string => iso(at(d) - DAY_MS);

export const FISCAL_MONTHS = MONTHS;
