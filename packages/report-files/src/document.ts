import { type ReportCell, type ReportTable, type ReportValue } from '@tably/domain';

/** A report ready to be written as a file: its tables and what stands above them. */
export interface ReportDocument {
  title: string;
  business: string;
  /** One location's name, several of them, or "All locations". */
  location: string;
  /** The days, in words: "Dec 1 to Dec 24, 2026". */
  period: string;
  /** Times are written on this clock unless a cell names its own. */
  timezone: string;
  /** The page's filters, in words: "Kind: Refunds". */
  filters?: readonly string[];
  /** What a reader must know: "Only the newest 100,000 lines". */
  notes?: readonly string[];
  /** The business's logo as a PNG or JPEG (PDF only). */
  logo?: Uint8Array | null;
  madeAt?: Date;
  tables: readonly ReportTable[];
}

export const fileTables = (doc: ReportDocument): ReportTable[] =>
  doc.tables.filter((t) => t.only !== 'csv');

/** Print is the PDF with every row in it or nothing: more rows than this take too long for one request. */
export const PRINT_MAX_ROWS = 10_000;
/** Rows of a report as people count them: headings and totals are not rows. */
export const rowCount = (tables: readonly ReportTable[]): number =>
  tables
    .filter((t) => t.only !== 'csv')
    .reduce((n, t) => n + t.rows.filter((r) => r.kind === undefined).length, 0);

/** True when a column holds amounts, counts or shares: it lines up on the right. */
export function isNumeric(cell: ReportCell | undefined): boolean {
  return typeof cell === 'object' && ['money', 'number', 'percent', 'quantity'].includes(cell.type);
}
export const numericColumns = (t: ReportTable, columns: number): boolean[] =>
  Array.from({ length: columns }, (_, c) => t.rows.some((r) => isNumeric(r.cells[c])));

export const columnsOf = (t: ReportTable): number =>
  t.rows.reduce((n, r) => Math.max(n, r.cells.length), t.head.length);

/** Formatters are slow to make and a long report has a hundred thousand cells: each is made once. */
const DATE = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
});
const numbers = new Map<number, Intl.NumberFormat>();
function numberFormat(decimals: number): Intl.NumberFormat {
  let f = numbers.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numbers.set(decimals, f);
  }
  return f;
}

/** "Dec 24, 2026" */
export const dayText = (day: string): string => DATE.format(new Date(`${day}T12:00:00Z`));

/** "Dec 1, 2026 to Dec 24, 2026", or one day. */
export const periodText = (from: string, to: string): string =>
  from === to ? dayText(from) : `${dayText(from)} to ${dayText(to)}`;

const clocks = new Map<string, Intl.DateTimeFormat>();
/** The date and time a clock on the wall showed, as if it were UTC: Excel's dates know no time zone. */
export function wallClock(at: string, timezone: string): number {
  let f = clocks.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    clocks.set(timezone, f);
  }
  const p = Object.fromEntries(
    f.formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]),
  ) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second);
}

/** "Dec 24, 2026, 7:48 PM" on a clock in `timezone`. */
export function timeText(at: string, timezone: string, dateOnly = false): string {
  return (dateOnly ? DATE : DATE_TIME).format(new Date(wallClock(at, timezone)));
}

/** A cell as a person reads it (the PDF). */
export function shownText(cell: ReportCell, timezone: string): string {
  if (typeof cell === 'string') return cell;
  return valueText(cell, timezone);
}

function valueText(v: ReportValue, timezone: string): string {
  switch (v.type) {
    case 'money':
      return (
        (v.minor < 0 ? '−$' : '$') +
        numberFormat(2).format(Math.abs(v.minor) / 100) +
        (v.per ? ` / ${v.per}` : '')
      );
    case 'number':
      return numberFormat(v.decimals).format(v.value);
    case 'day':
      return dayText(v.day);
    case 'time':
      return timeText(v.at, v.timezone ?? timezone, v.dateOnly);
    case 'percent':
    case 'quantity':
      return v.text;
  }
}
