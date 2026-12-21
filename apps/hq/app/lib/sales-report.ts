import { addDays, type SalesReport, type SalesSummary } from '@tably/domain';
import { formatMoney } from './money';
import { day, money } from './reports';

/** Range chips of the sales reports (design `05 finance/sales-summary`). */
export const SALES_RANGES = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 days' },
  { key: 'month', label: 'This month' },
  { key: 'last-month', label: 'Last month' },
  { key: 'custom', label: 'Custom…' },
] as const;
export type SalesRange = (typeof SALES_RANGES)[number]['key'];

export const salesRangeOf = (v: string | null): SalesRange =>
  SALES_RANGES.some((r) => r.key === v) ? (v as SalesRange) : 'month';

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** The trading days of a range chip, `today` being the location's trading day now. */
export function rangeDays(
  range: SalesRange,
  today: string,
  custom: { from: string | null; to: string | null } = { from: null, to: null },
): { from: string; to: string } {
  const monthStart = `${today.slice(0, 8)}01`;
  switch (range) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case '7d':
      return { from: addDays(today, -6), to: today };
    case 'last-month': {
      const end = addDays(monthStart, -1);
      return { from: `${end.slice(0, 8)}01`, to: end };
    }
    case 'custom':
      if (isDay(custom.from) && isDay(custom.to))
        return custom.from <= custom.to
          ? { from: custom.from, to: custom.to }
          : { from: custom.to, to: custom.from };
      return { from: monthStart, to: today };
    default:
      return { from: monthStart, to: today };
  }
}

/** "1 Dec to 21 Dec", or one day. */
export const daysLabel = (from: string, to: string) =>
  from === to ? day(from) : `${day(from)} to ${day(to)}`;

/** Change against the previous period: "+6.8%", or null when there is nothing to compare with. */
export function change(now: number, before: number | undefined): number | null {
  if (before === undefined || before === 0) return null;
  return ((now - before) * 100) / Math.abs(before);
}
export const changeLabel = (c: number) =>
  `${c > 0 ? '+' : c < 0 ? '−' : ''}${Math.abs(c).toFixed(1)}%`;

/** The hours of the "By hour" chart: from the first to the last hour with sales (at least 11 am to 10 pm). */
export function hourRange(s: SalesSummary): { hour: number; netMinor: number }[] {
  const hours = s.byHour.map((h) => h.hour);
  const lo = Math.min(11, ...hours);
  const hi = Math.max(22, ...hours);
  const of = new Map(s.byHour.map((h) => [h.hour, h.netMinor]));
  return Array.from({ length: hi - lo + 1 }, (_, i) => ({
    hour: lo + i,
    netMinor: of.get(lo + i) ?? 0,
  }));
}
export const hourLabel = (h: number) =>
  h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`;

/** Category rows with the previous period's net matched by category. */
export function categoryRows(report: SalesReport) {
  const before = new Map(
    (report.previous?.summary.byCategory ?? []).map((c) => [c.categoryId ?? '', c.netMinor]),
  );
  return report.current.byCategory.map((c) => ({
    ...c,
    change: report.previous ? change(c.netMinor, before.get(c.categoryId ?? '') ?? 0) : null,
  }));
}

const plain = (minor: number) => (minor / 100).toFixed(2);

/** The CSV of the summary: one row per day, then categories, then the totals and the books. */
export function salesRows(report: SalesReport): string[][] {
  const s = report.current;
  const rows: string[][] = [
    ['Sales summary', report.from, report.to, report.locations.map((l) => l.name).join(' + ')],
    [],
    ['Day', 'Orders', 'Net sales'],
    ...s.byDay.map((d) => [d.day, String(d.orders), plain(d.netMinor)]),
    [],
    ['Category', 'Orders', 'Units', 'Net', 'Tax', 'Gross'],
    ...s.byCategory.map((c) => [
      c.name,
      String(c.orders),
      String(c.units),
      plain(c.netMinor),
      plain(c.taxMinor),
      plain(c.grossMinor),
    ]),
    [],
    ['Orders', String(s.totals.orders)],
    ['Covers', String(s.totals.covers)],
    ['Net sales before refunds', plain(s.totals.netSalesMinor)],
    ['Refunds (net)', plain(-s.totals.refunds.netMinor)],
    ['Net sales', plain(s.netMinor)],
    ['Sales tax', plain(s.taxMinor)],
    ['Tips', plain(s.tipsMinor)],
    ...s.totals.payments.map((p) => [`Paid by ${p.method}`, plain(p.amountMinor)]),
    ['Books: net sales', plain(report.ledger.netMinor)],
    ['Books: sales tax', plain(report.ledger.taxMinor)],
    ['Books: tips', plain(report.ledger.tipsMinor)],
  ];
  return rows;
}

/** Tile and table money: "$1,234.56", negatives with a real minus. */
export const salesMoney = (v: number) => (v < 0 ? money(v) : formatMoney(v));
