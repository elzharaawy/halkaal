import type { Account } from './types';

/**
 * Financial statements (phase 5 slice 6), pure. Inputs are each account's debit and credit totals over a span of the
 * journal (the API sums them in SQL); several spans make several columns (a comparison, or one per location).
 *
 * Signs: every amount is what it does to profit or to the balance sheet's own side. P&L: credit − debit, so revenue
 * is positive and costs negative (HQ prints negatives in parentheses). Balance sheet: assets debit − credit,
 * liabilities and equity credit − debit.
 */

export interface StatementAccount extends Account {
  /** A heading that groups accounts into one line ("Rent", "Wages & salaries"); null = the account's own line. */
  readonly reportGroup?: string | null;
}

export interface AccountMovement {
  readonly accountId: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

export interface StatementRow {
  /** `group:<name>` or the account id. */
  readonly key: string;
  readonly label: string;
  /** Lowest code in the row (sorting, and the general ledger link when it is one account). */
  readonly code: string;
  readonly accountIds: readonly string[];
  /** One amount per column. */
  readonly amountsMinor: readonly number[];
}

export interface StatementSection<K extends string = string> {
  readonly key: K;
  readonly label: string;
  readonly rows: readonly StatementRow[];
  readonly totalMinor: readonly number[];
}

export const PNL_SECTIONS = [
  { key: 'revenue', label: 'Revenue' },
  { key: 'cost_of_sales', label: 'Cost of sales' },
  { key: 'operating_expenses', label: 'Operating expenses' },
  { key: 'other', label: 'Other income and expenses' },
] as const;
export type PnlSectionKey = (typeof PNL_SECTIONS)[number]['key'];

/**
 * Where an account goes on the P&L, from its code (decision: the layout comes from the codes, `report_group` only
 * names lines): 4 revenue, 5 cost of sales, 6-7 operating expenses, 8 other income, 9 other expenses. Balance sheet
 * accounts are not on it.
 */
export function pnlSectionOf(a: Pick<Account, 'type' | 'code'>): PnlSectionKey | null {
  const d = a.code[0];
  if (a.type === 'revenue') return d === '4' ? 'revenue' : 'other';
  if (a.type === 'expense') {
    if (d === '5') return 'cost_of_sales';
    if (d === '6' || d === '7') return 'operating_expenses';
    return 'other';
  }
  return null;
}

const zeros = (n: number) => Array.from({ length: n }, () => 0);
const clean = (v: number) => (v === 0 ? 0 : v);

/** Lines of one section: accounts grouped by report group, ordered by their lowest code; empty lines dropped. */
function rowsOf(
  accounts: readonly StatementAccount[],
  columns: readonly (readonly AccountMovement[])[],
  sign: (a: StatementAccount) => 1 | -1,
): StatementRow[] {
  const byAccount = columns.map((col) => {
    const m = new Map<string, number>();
    for (const x of col)
      m.set(x.accountId, (m.get(x.accountId) ?? 0) + x.debitMinor - x.creditMinor);
    return m;
  });
  const rows = new Map<string, { label: string; code: string; ids: string[]; amounts: number[] }>();
  for (const a of [...accounts].sort((x, y) => x.code.localeCompare(y.code))) {
    const group = a.reportGroup?.trim();
    const key = group ? `group:${group}` : a.id;
    const row = rows.get(key) ?? {
      label: group || a.name,
      code: a.code,
      ids: [],
      amounts: zeros(columns.length),
    };
    row.ids.push(a.id);
    byAccount.forEach((m, i) => {
      row.amounts[i]! += sign(a) * (m.get(a.id) ?? 0);
    });
    rows.set(key, row);
  }
  return [...rows.entries()]
    .filter(([, r]) => r.amounts.some((v) => v !== 0))
    .map(([key, r]) => ({
      key,
      label: r.label,
      code: r.code,
      accountIds: r.ids,
      amountsMinor: r.amounts.map(clean),
    }));
}

const sum = (rows: readonly StatementRow[], n: number) =>
  zeros(n).map((_, i) => clean(rows.reduce((s, r) => s + r.amountsMinor[i]!, 0)));
const plus = (...parts: (readonly number[])[]) =>
  parts[0]!.map((_, i) => clean(parts.reduce((s, p) => s + p[i]!, 0)));

export interface ProfitAndLoss {
  readonly sections: readonly StatementSection<PnlSectionKey>[];
  readonly revenueMinor: readonly number[];
  readonly grossProfitMinor: readonly number[];
  readonly operatingProfitMinor: readonly number[];
  readonly netProfitMinor: readonly number[];
}

/** The P&L of each column's movements (one span each). */
export function profitAndLoss(
  accounts: readonly StatementAccount[],
  columns: readonly (readonly AccountMovement[])[],
): ProfitAndLoss {
  const n = columns.length;
  const sections = PNL_SECTIONS.map(({ key, label }) => {
    const rows = rowsOf(
      accounts.filter((a) => pnlSectionOf(a) === key),
      columns,
      () => -1,
    );
    return { key, label, rows, totalMinor: sum(rows, n) };
  });
  const total = (k: PnlSectionKey) => sections.find((s) => s.key === k)!.totalMinor;
  const grossProfitMinor = plus(total('revenue'), total('cost_of_sales'));
  const operatingProfitMinor = plus(grossProfitMinor, total('operating_expenses'));
  return {
    sections,
    revenueMinor: total('revenue'),
    grossProfitMinor,
    operatingProfitMinor,
    netProfitMinor: plus(operatingProfitMinor, total('other')),
  };
}

/** Profit of a span: credits minus debits of the P&L accounts. */
export function netProfit(
  accounts: readonly Pick<Account, 'id' | 'type' | 'code'>[],
  movements: readonly AccountMovement[],
): number {
  const pnl = new Set(accounts.filter((a) => pnlSectionOf(a) !== null).map((a) => a.id));
  return clean(
    movements.reduce((s, m) => (pnl.has(m.accountId) ? s + m.creditMinor - m.debitMinor : s), 0),
  );
}

export const BALANCE_SHEET_SECTIONS = [
  { key: 'assets', label: 'Assets' },
  { key: 'liabilities', label: 'Liabilities' },
  { key: 'equity', label: 'Equity' },
] as const;
export type BalanceSheetSectionKey = (typeof BALANCE_SHEET_SECTIONS)[number]['key'];

/** One balance sheet date: everything up to it, and everything before its fiscal year started. */
export interface BalanceSheetColumn {
  readonly closing: readonly AccountMovement[];
  readonly beforeYear: readonly AccountMovement[];
}

export interface BalanceSheet {
  readonly sections: readonly StatementSection<BalanceSheetSectionKey>[];
  readonly totalAssetsMinor: readonly number[];
  readonly totalLiabilitiesMinor: readonly number[];
  readonly totalEquityMinor: readonly number[];
  readonly liabilitiesAndEquityMinor: readonly number[];
  /** Assets = liabilities + equity (invariant 5); false only if the journal itself does not balance. */
  readonly balanced: readonly boolean[];
}

/** Computed equity lines: there is no year-end closing entry, so the P&L accounts' totals are carried here. */
export const EARLIER_YEARS_KEY = 'computed:earlier-years';
export const CURRENT_YEAR_KEY = 'computed:current-year';

/**
 * The balance sheet at each column's date. Equity is the equity accounts plus two computed lines: the result of the
 * years before the current fiscal year ("Retained earnings") and the current year's result so far.
 */
export function balanceSheet(
  accounts: readonly StatementAccount[],
  columns: readonly BalanceSheetColumn[],
): BalanceSheet {
  const n = columns.length;
  const closing = columns.map((c) => c.closing);
  const assets = rowsOf(
    accounts.filter((a) => a.type === 'asset'),
    closing,
    () => 1,
  );
  const liabilities = rowsOf(
    accounts.filter((a) => a.type === 'liability'),
    closing,
    () => -1,
  );
  const earlier = columns.map((c) => netProfit(accounts, c.beforeYear));
  const current = columns.map((c, i) => clean(netProfit(accounts, c.closing) - earlier[i]!));
  const computed = (key: string, label: string, amounts: number[]): StatementRow[] =>
    amounts.some((v) => v !== 0)
      ? [{ key, label, code: '', accountIds: [], amountsMinor: amounts }]
      : [];
  const equity = [
    ...rowsOf(
      accounts.filter((a) => a.type === 'equity'),
      closing,
      () => -1,
    ),
    ...computed(EARLIER_YEARS_KEY, 'Retained earnings', earlier),
    ...computed(CURRENT_YEAR_KEY, 'Current year result', current),
  ];
  const totalAssetsMinor = sum(assets, n);
  const totalLiabilitiesMinor = sum(liabilities, n);
  const totalEquityMinor = sum(equity, n);
  const liabilitiesAndEquityMinor = plus(totalLiabilitiesMinor, totalEquityMinor);
  return {
    sections: [
      { key: 'assets', label: 'Assets', rows: assets, totalMinor: totalAssetsMinor },
      {
        key: 'liabilities',
        label: 'Liabilities',
        rows: liabilities,
        totalMinor: totalLiabilitiesMinor,
      },
      { key: 'equity', label: 'Equity', rows: equity, totalMinor: totalEquityMinor },
    ],
    totalAssetsMinor,
    totalLiabilitiesMinor,
    totalEquityMinor,
    liabilitiesAndEquityMinor,
    balanced: totalAssetsMinor.map((a, i) => a === liabilitiesAndEquityMinor[i]),
  };
}

/** First day of the fiscal year a day falls in (`startMonth` 1-12, the organisation's setting). */
export function fiscalYearStart(day: string, startMonth: number): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const y = month >= startMonth ? year : year - 1;
  return `${String(y).padStart(4, '0')}-${String(startMonth).padStart(2, '0')}-01`;
}
