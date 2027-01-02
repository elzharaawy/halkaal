import {
  csvAmount,
  moneyCell,
  type ReportCell,
  type ReportTable,
  type ReportValue,
} from './report-table';
import type { BalanceSheetReport, ProfitLoss, StatementSectionDto } from './statements';

/**
 * Display helpers for the profit and loss and the balance sheet (designs `Finance – Profit & loss`, `Finance –
 * Balance sheet`): the lines in order, with section headings, totals and results, and their CSV.
 */

export interface StatementLine {
  key: string;
  kind: 'heading' | 'row' | 'total' | 'result';
  label: string;
  /** One per column (empty for a heading). */
  values: number[];
  /** The account's general ledger, when the line is exactly one account. */
  accountId?: string;
}

const heading = (s: StatementSectionDto): StatementLine => ({
  key: `h:${s.key}`,
  kind: 'heading',
  label: s.label,
  values: [],
});
const rows = (s: StatementSectionDto): StatementLine[] =>
  s.rows.map((r) => ({
    key: r.key,
    kind: 'row',
    label: r.label,
    values: r.amountsMinor,
    ...(r.accountIds.length === 1 ? { accountId: r.accountIds[0] } : {}),
  }));

/** An extra P&L column; `minor` when it holds money (printed like the other amounts). */
export interface StatementExtra {
  label: string;
  value: (l: StatementLine) => string;
  minor?: (l: StatementLine) => number | null;
  /** When it holds a share: its fraction (0.125 = 12.5%). */
  share?: (l: StatementLine) => number | null;
}

/**
 * P&L lines: Revenue, Total revenue; Cost of sales, Gross profit; Operating expenses, Total operating expenses,
 * Operating profit; Other income and expenses (only when used), Net profit.
 */
export function profitLossLines(p: ProfitLoss): StatementLine[] {
  const by = (k: string) => p.sections.find((s) => s.key === k)!;
  const revenue = by('revenue');
  const cost = by('cost_of_sales');
  const opex = by('operating_expenses');
  const other = by('other');
  const out: StatementLine[] = [heading(revenue), ...rows(revenue)];
  out.push({ key: 't:revenue', kind: 'total', label: 'Total revenue', values: revenue.totalMinor });
  out.push(heading(cost), ...rows(cost));
  out.push({ key: 'r:gross', kind: 'result', label: 'Gross profit', values: p.grossProfitMinor });
  out.push(heading(opex), ...rows(opex));
  out.push({
    key: 't:opex',
    kind: 'total',
    label: 'Total operating expenses',
    values: opex.totalMinor,
  });
  if (other.rows.length > 0) {
    out.push({
      key: 'r:operating',
      kind: 'result',
      label: 'Operating profit',
      values: p.operatingProfitMinor,
    });
    out.push(heading(other), ...rows(other));
  }
  out.push({ key: 'r:net', kind: 'result', label: 'Net profit', values: p.netProfitMinor });
  return out;
}

/** Balance sheet lines: Assets, Total assets; Liabilities, Total liabilities; Equity, Total equity; L + E. */
export function balanceSheetLines(b: BalanceSheetReport): StatementLine[] {
  const by = (k: string) => b.sections.find((s) => s.key === k)!;
  const out: StatementLine[] = [];
  for (const [key, total] of [
    ['assets', 'Total assets'],
    ['liabilities', 'Total liabilities'],
    ['equity', 'Total equity'],
  ] as const) {
    const s = by(key);
    out.push(heading(s), ...rows(s), {
      key: `t:${key}`,
      kind: key === 'assets' ? 'result' : 'total',
      label: total,
      values: s.totalMinor,
    });
  }
  out.push({
    key: 'r:le',
    kind: 'result',
    label: 'Total liabilities & equity',
    values: b.liabilitiesAndEquityMinor,
  });
  return out;
}

const NUMBER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** "1,234.56"; a negative in parentheses, "(1,234.56)", as accountants print it. */
export function statementAmount(minor: number): string {
  const text = NUMBER.format(Math.abs(minor) / 100);
  return minor < 0 ? `(${text})` : text;
}

/** Share of sales, one decimal; a negative (a loss) in parentheses. Null when there are no sales. */
export function percentOfSales(minor: number, revenueMinor: number): string | null {
  if (revenueMinor === 0) return null;
  const share = `${((Math.abs(minor) / Math.abs(revenueMinor)) * 100).toFixed(1)}%`;
  return minor < 0 ? `(${share})` : share;
}

/** A statement as a table: the line, a column per period / location, and the extras given (change, %). */
export function statementTable(
  title: string,
  lines: readonly StatementLine[],
  columns: readonly string[],
  extras: readonly StatementExtra[] = [],
): ReportTable {
  const extra = (e: StatementExtra, l: StatementLine): ReportCell => {
    const text = e.value(l);
    if (text === '') return '';
    const minor = e.minor?.(l) ?? null;
    if (minor !== null) return moneyCell(minor, text);
    const share = e.share?.(l) ?? null;
    return share === null ? text : ({ type: 'percent', value: share, text } satisfies ReportValue);
  };
  return {
    title,
    head: ['Line', ...columns, ...extras.map((e) => e.label)],
    rows: lines.map((l) =>
      l.kind === 'heading'
        ? {
            kind: 'heading',
            cells: [l.label.toUpperCase(), ...columns.map(() => ''), ...extras.map(() => '')],
          }
        : {
            ...(l.kind === 'row' ? {} : { kind: 'total' as const }),
            cells: [
              l.label,
              ...l.values.map((v) => moneyCell(v)),
              ...extras.map((e) => extra(e, l)),
            ],
          },
    ),
  };
}

export const profitLossTables = (p: ProfitLoss): ReportTable[] => [
  statementTable(
    'Profit and loss',
    profitLossLines(p),
    p.columns.map((c) => c.label),
    profitLossExtras(p),
  ),
];
export const balanceSheetTables = (b: BalanceSheetReport): ReportTable[] => [
  statementTable(
    'Balance sheet',
    balanceSheetLines(b),
    b.columns.map((c) => c.label),
  ),
];

/** The extra P&L columns: the change between two periods, and the share of sales of the first (or the total). */
export function profitLossExtras(p: ProfitLoss): StatementExtra[] {
  const extras: StatementExtra[] = [];
  if (p.by === 'period' && p.columns.length === 2) {
    const change = (l: StatementLine) =>
      l.values.length === 2 ? l.values[0]! - l.values[1]! : null;
    extras.push({
      label: 'Change',
      value: (l) => {
        const c = change(l);
        return c === null ? '' : csvAmount(c);
      },
      minor: change,
    });
  }
  const base = p.by === 'location' ? p.columns.length - 1 : 0;
  const revenue = p.revenueMinor[base] ?? 0;
  extras.push({
    label: '% of sales',
    // Costs are negative on the statement but read as a csvAmount share of sales; a loss keeps its sign.
    value: (l) => {
      const v = l.values[base];
      if (v === undefined) return '';
      return percentOfSales(l.kind === 'result' ? v : Math.abs(v), revenue) ?? '';
    },
    share: (l) => {
      const v = l.values[base];
      if (v === undefined || revenue === 0) return null;
      return (l.kind === 'result' ? v : Math.abs(v)) / Math.abs(revenue);
    },
  });
  return extras;
}
