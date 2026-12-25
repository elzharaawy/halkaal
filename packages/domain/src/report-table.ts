import { type StockBaseUnit } from './quantity';

/*
 * A report as tables of typed cells: the one source of its CSV, Excel and PDF files, in HQ and in scheduled e-mails, so
 * they cannot differ. A plain string is text somebody may have typed (a dish, a reason, a location's name): it must never
 * run as a formula. A value carries what it is, for a real number or date in Excel, beside its text in the CSV.
 */

export type ReportValue = {
  /** As it stands in the CSV. */
  text: string;
} & (
  | { type: 'money'; minor: number; /** A price for one of these: "kg". */ per?: string }
  | { type: 'number'; value: number; decimals: number }
  /** `value` is the fraction: 0.125 = 12.5%. */
  | { type: 'percent'; value: number }
  | { type: 'quantity'; milli: number; unit: StockBaseUnit }
  | { type: 'day'; day: string }
  /** An instant, shown on the clock of `timezone` (default: the report's). */
  | { type: 'time'; at: string; timezone?: string; dateOnly?: boolean }
);
export type ReportCell = string | ReportValue;

export interface ReportRow {
  cells: readonly ReportCell[];
  /** `heading` starts a group of rows; `total` closes one. */
  kind?: 'heading' | 'total';
  /** Left out of the CSV, whose layout people's spreadsheets already read. */
  notInCsv?: boolean;
}

export interface ReportTable {
  /** Names the Excel sheet and heads the table in the PDF. */
  title: string;
  /** Empty for pairs of a label and a value. */
  head: readonly string[];
  rows: readonly ReportRow[];
  /** A table only the CSV has, or that it does not have. */
  only?: 'csv' | 'files';
}

/** Amounts in a CSV are plain numbers ("1234.56", "-5.00"), so a spreadsheet can add them up. */
export const csvAmount = (minor: number): string => (minor / 100).toFixed(2);

export const moneyCell = (minor: number, text = csvAmount(minor), per?: string): ReportValue => ({
  type: 'money',
  minor,
  text,
  ...(per ? { per } : {}),
});
/** A debit or credit: blank for zero. */
export const sideCell = (minor: number): ReportCell => (minor ? moneyCell(minor) : '');
export const numberCell = (value: number, decimals = 0): ReportValue => ({
  type: 'number',
  value,
  decimals,
  text: decimals ? value.toFixed(decimals) : String(value),
});
export const dayCell = (day: string): ReportValue => ({ type: 'day', day, text: day });
export const timeCell = (at: string, timezone?: string): ReportValue => ({
  type: 'time',
  at,
  text: at,
  ...(timezone ? { timezone } : {}),
});

export const rowOf = (...cells: ReportCell[]): ReportRow => ({ cells });
export const totalRow = (...cells: ReportCell[]): ReportRow => ({ cells, kind: 'total' });
/** A total the page shows but the CSV never had. */
export const filesTotal = (...cells: ReportCell[]): ReportRow => ({
  cells,
  kind: 'total',
  notInCsv: true,
});

/**
 * Text a spreadsheet could take for a formula: it starts with = + - @ (also the full-width ones, which some versions
 * read the same), after blanks or not, or with a tab or a line break (OWASP, "CSV Injection").
 */
export const looksLikeFormula = (text: string): boolean =>
  /^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(text);

const csvCell = (cell: ReportCell): string => {
  if (typeof cell !== 'string') return cell.text;
  return looksLikeFormula(cell) ? `'${cell}` : cell;
};

/** Rows of text as they are, as a CSV file body (UTF-8 with a BOM, for spreadsheets). Prefer `reportCsv`. */
export const rawCsv = (rows: readonly (readonly string[])[]): string =>
  `\uFEFF${rows
    .map((r) => r.map((v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(','))
    .join('\r\n')}\r\n`;

/** The CSV's rows: each table with its head, an empty row between two. Typed text that looks like a formula gets a '. */
export function csvRows(tables: readonly ReportTable[]): string[][] {
  const out: string[][] = [];
  for (const t of tables) {
    if (t.only === 'files') continue;
    if (out.length) out.push([]);
    if (t.head.length) out.push(t.head.map(csvCell));
    for (const r of t.rows) if (!r.notInCsv) out.push(r.cells.map(csvCell));
  }
  return out;
}

export const reportCsv = (tables: readonly ReportTable[]): string => rawCsv(csvRows(tables));

export const REPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const REPORT_FORMAT_LABEL: Record<ReportFormat, string> = {
  csv: 'CSV',
  xlsx: 'Excel (.xlsx)',
  pdf: 'PDF',
};
