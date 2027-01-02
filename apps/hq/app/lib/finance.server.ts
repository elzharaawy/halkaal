import {
  addMonths,
  LEDGER_EXPORT_ROWS,
  tradingDay,
  type CashFlowEntries,
  type CashFlowReport,
  type ChartOfAccounts,
  type TransferBalances,
  type ExpenseList,
  type GeneralLedger,
  type JournalList,
  type Location,
  type TrialBalanceReport,
  type BalanceSheetReport,
  type JournalExport,
  type MonthEnd,
  type ProfitLoss,
  type SalesTaxReport,
} from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { financeDays, financeRangeOf } from './finance';
import { refuseToPrint } from './report-file.server';
import { readLocationId } from './session.server';

/**
 * What a finance page asks for. The business is the selected location's; the books are the whole business's unless
 * `location` names one of its locations (`all` by default: finance is consolidated). The days are the selected
 * location's trading days.
 */
export async function financeQuery(request: Request, context: Ctx) {
  const q = new URL(request.url).searchParams;
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const anchor = locations.find((l) => l.id === saved) ?? locations[0];
  if (!anchor) throw new Response('Add a location first', { status: 404 });
  const choices = locations.filter((l) => l.businessId === anchor.businessId);
  const location = choices.find((l) => l.id === q.get('location')) ?? null;
  const range = financeRangeOf(q.get('range'));
  const today = tradingDay(new Date(), anchor.timezone, anchor.dayRolloverHour);
  const { from, to } = financeDays(range, today, { from: q.get('from'), to: q.get('to') });
  return {
    businessId: anchor.businessId,
    query: q,
    today,
    range,
    from,
    to,
    locationId: location?.id ?? 'all',
    choices: choices.map((l) => ({ id: l.id, name: l.name })),
    /** The business's locations that sell (no head office), and the one HQ is on. */
    venues: choices.filter((l) => l.kind === 'venue').map((l) => ({ id: l.id, name: l.name })),
    anchorId: anchor.id,
  };
}

export function loadChart(context: Ctx, businessId: string) {
  return apiOrThrow<ChartOfAccounts>(context, `/businesses/${businessId}/accounts`);
}

/** What a journal typed by hand can be posted to: never system accounts (decision 5) or archived ones. */
export async function loadJournalChoices(
  context: Ctx,
  f: { businessId: string; choices: { id: string; name: string }[] },
) {
  const chart = await loadChart(context, f.businessId);
  return {
    accounts: chart.accounts
      .filter((a) => a.isActive && !a.isSystem)
      .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` })),
    locations: f.choices,
  };
}

/**
 * The journal page (`/finance/journal`): search, range, location, account, page. Changed and deleted entries are left
 * out unless `cancelled=1`; an export (`limit`) always has them.
 */
export async function loadJournal(request: Request, context: Ctx, limit?: number) {
  const f = await financeQuery(request, context);
  const api = new URLSearchParams({ from: f.from, to: f.to });
  if (f.locationId !== 'all') api.set('locationId', f.locationId);
  const search = f.query.get('q')?.trim();
  if (search) api.set('q', search);
  const account = f.query.get('account');
  if (account) api.set('accountId', account);
  const offset = Math.max(0, Number(f.query.get('offset')) || 0);
  api.set('offset', String(offset));
  if (limit) api.set('limit', String(limit));
  const showCancelled = f.query.get('cancelled') === '1';
  if (!limit && !showCancelled) api.set('hideCancelled', 'true');
  const journal = await apiOrThrow<JournalList>(
    context,
    `/businesses/${f.businessId}/journal?${api.toString()}`,
  );
  return { ...f, journal, search: search ?? '', account, showCancelled };
}

/** The journal's whole range for an export, whatever page is open: 200 entries a request. */
export async function loadEveryEntry(request: Request, context: Ctx) {
  const url = new URL(request.url);
  url.searchParams.delete('offset');
  const first = await loadJournal(new Request(url, request), context, 200);
  refuseToPrint(request, first.journal.total);
  const entries = [...first.journal.entries];
  while (entries.length < first.journal.total) {
    url.searchParams.set('offset', String(entries.length));
    const { journal } = await loadJournal(new Request(url, request), context, 200);
    if (journal.entries.length === 0) break;
    entries.push(...journal.entries);
  }
  return { ...first, journal: { ...first.journal, entries } };
}

/** The expenses (`/finance/expenses`): one page of them, or for an export every row. */
export async function loadExpenses(request: Request, context: Ctx, every = false) {
  const f = await financeQuery(request, context);
  const api = new URLSearchParams({ from: f.from, to: f.to });
  if (f.locationId !== 'all') api.set('locationId', f.locationId);
  const category = f.query.get('category') || null;
  const source = f.query.get('source') || null;
  if (category) api.set('accountId', category);
  if (source) api.set('source', source);
  const page = (offset: number) => {
    api.set('offset', String(offset));
    return apiOrThrow<ExpenseList>(
      context,
      `/businesses/${f.businessId}/expenses?${api.toString()}`,
    );
  };
  if (every) api.set('limit', '1000');
  const list = await page(every ? 0 : Math.max(0, Number(f.query.get('offset')) || 0));
  if (every) refuseToPrint(request, list.total);
  while (every && list.rows.length < list.total) {
    const next = await page(list.rows.length);
    if (next.rows.length === 0) break;
    list.rows.push(...next.rows);
  }
  return { ...f, list, category, source };
}

/** The general ledger of the chosen account (`account`, default the first with lines); for an export every line. */
export async function loadLedger(request: Request, context: Ctx, every = false) {
  const f = await financeQuery(request, context);
  const chart = await loadChart(context, f.businessId);
  const wanted = f.query.get('account');
  const account =
    chart.accounts.find((a) => a.id === wanted) ??
    chart.accounts.find((a) => a.lines > 0) ??
    chart.accounts[0];
  if (!account) throw new Response('This business has no chart of accounts', { status: 404 });
  const api = new URLSearchParams({ accountId: account.id, from: f.from, to: f.to });
  if (f.locationId !== 'all') api.set('locationId', f.locationId);
  if (every) api.set('limit', String(LEDGER_EXPORT_ROWS));
  const ledger = await apiOrThrow<GeneralLedger>(
    context,
    `/businesses/${f.businessId}/general-ledger?${api.toString()}`,
  );
  if (every) refuseToPrint(request, ledger.rows.length + ledger.omitted);
  return { ...f, chart: chart.accounts, ledger };
}

/** The trial balance as of `asOf` (default today). */
export async function loadTrialBalance(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const raw = f.query.get('asOf');
  const asOf = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : f.today;
  const api = new URLSearchParams({ asOf });
  if (f.locationId !== 'all') api.set('locationId', f.locationId);
  const report = await apiOrThrow<TrialBalanceReport>(
    context,
    `/businesses/${f.businessId}/trial-balance?${api.toString()}`,
  );
  return { ...f, report };
}

/** The profit and loss (`/finance/profit-loss`): range, location, compare (previous / year / none), by location. */
export async function loadProfitLoss(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const compare =
    (['previous', 'year', 'none'] as const).find((c) => c === f.query.get('compare')) ?? 'previous';
  const by = f.query.get('by') === 'location' ? 'location' : 'period';
  const api = new URLSearchParams({ from: f.from, to: f.to, compare, by });
  if (by === 'period' && f.locationId !== 'all') api.set('locationId', f.locationId);
  const report = await apiOrThrow<ProfitLoss>(
    context,
    `/businesses/${f.businessId}/profit-loss?${api.toString()}`,
  );
  return { ...f, report, compare, by };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The balance sheet (`/finance/balance-sheet`): as of a day (default today), compared with another (optional). */
export async function loadBalanceSheet(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const rawAsOf = f.query.get('asOf');
  const asOf = rawAsOf && ISO_DAY.test(rawAsOf) ? rawAsOf : f.today;
  const rawCompare = f.query.get('compareTo');
  const compareTo =
    rawCompare && ISO_DAY.test(rawCompare) && rawCompare !== asOf ? rawCompare : null;
  const api = new URLSearchParams({ asOf });
  if (compareTo) api.set('compareTo', compareTo);
  const report = await apiOrThrow<BalanceSheetReport>(
    context,
    `/businesses/${f.businessId}/balance-sheet?${api.toString()}`,
  );
  return { ...f, report, asOf, compareTo };
}

/** What the cash flow pages ask the API: days, location, the cash accounts left out. */
function cashFlowQuery(f: Awaited<ReturnType<typeof financeQuery>>) {
  const api = new URLSearchParams({ from: f.from, to: f.to });
  if (f.locationId !== 'all') api.set('locationId', f.locationId);
  const without = f.query.get('without');
  if (without) api.set('without', without);
  return api;
}

/** The cash flow statement (`/finance/cash-flow`). */
export async function loadCashFlow(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const report = await apiOrThrow<CashFlowReport>(
    context,
    `/businesses/${f.businessId}/cash-flow?${cashFlowQuery(f).toString()}`,
  );
  return { ...f, report };
}

/** The entries behind one of its lines (`/finance/cash-flow/line?line=`). */
export async function loadCashFlowLine(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const api = cashFlowQuery(f);
  api.set('line', f.query.get('line') ?? '');
  api.set('offset', String(Math.max(0, Number(f.query.get('offset')) || 0)));
  const report = await apiOrThrow<CashFlowEntries>(
    context,
    `/businesses/${f.businessId}/cash-flow/entries?${api.toString()}`,
  );
  return { report, locationName: f.choices.find((l) => l.id === f.locationId)?.name ?? null };
}

/** The accounts a balance transfer may move, as of `asOf` (default today), for all or for one location. */
export async function loadTransfer(request: Request, context: Ctx) {
  const f = await financeQuery(request, context);
  const api = new URLSearchParams();
  const asOf = f.query.get('asOf');
  if (asOf && ISO_DAY.test(asOf)) api.set('asOf', asOf);
  if (f.locationId !== 'all') api.set('locationId', f.locationId);
  const balances = await apiOrThrow<TransferBalances>(
    context,
    `/businesses/${f.businessId}/transfer-balances?${api.toString()}`,
  );
  return { balances, choices: f.choices };
}

/** The month asked for (`?month=2026-11`), by default the one before this: the one due, or to be closed. */
const monthOf = (query: URLSearchParams, today: string) => {
  const raw = query.get('month');
  return raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : addMonths(today.slice(0, 7), -1);
};

async function loadMonth<T>(request: Request, context: Ctx, path: string) {
  const f = await financeQuery(request, context);
  const month = monthOf(f.query, f.today);
  const report = await apiOrThrow<T>(context, `/businesses/${f.businessId}/${path}?month=${month}`);
  return { report, today: f.today };
}

/** Sales tax of a month (`/finance/sales-tax`). */
export const loadSalesTax = (request: Request, context: Ctx) =>
  loadMonth<SalesTaxReport>(request, context, 'sales-tax');

/** The month end (`/finance/close`). */
export const loadMonthEnd = (request: Request, context: Ctx) =>
  loadMonth<MonthEnd>(request, context, 'month-end');

/** Every journal line of a month, for the accountant's files. */
export const loadJournalExport = (request: Request, context: Ctx) =>
  loadMonth<JournalExport>(request, context, 'journal-export');
