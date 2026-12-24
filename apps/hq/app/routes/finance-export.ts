import { csvOf } from '../lib/sales-report';
import { journalRows, ledgerRows, trialBalanceRows } from '../lib/finance';
import {
  loadBalanceSheet,
  loadExpenses,
  loadJournal,
  loadLedger,
  loadProfitLoss,
  loadJournalExport,
  loadSalesTax,
  loadTrialBalance,
} from '../lib/finance.server';
import {
  balanceSheetLines,
  expenseRows,
  profitLossExtras,
  profitLossLines,
  salesTaxRows,
  journalLineRows,
  quickBooksFiles,
  statementCsv,
} from '@tably/domain';
import type { Route } from './+types/finance-export';

const csv = (rows: string[][], name: string) =>
  new Response(csvOf(rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}.csv"`,
    },
  });

/**
 * The finance pages as CSV, with the page's own query
 * (`/finance/export/expenses|journal|ledger|trial-balance|profit-loss|balance-sheet|sales-tax|
 * month-journal|quickbooks`).
 */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  switch (params.report) {
    case 'journal': {
      // The whole range, not one page: up to 200 entries per request.
      const url = new URL(request.url);
      const first = await loadJournal(request, context, 200);
      const entries = [...first.journal.entries];
      while (entries.length < first.journal.total && entries.length < 10_000) {
        url.searchParams.set('offset', String(entries.length));
        const next = await loadJournal(new Request(url, request), context, 200);
        if (next.journal.entries.length === 0) break;
        entries.push(...next.journal.entries);
      }
      const j = { ...first.journal, entries };
      return csv(journalRows(j), `journal-${j.from}-to-${j.to}`);
    }
    case 'expenses': {
      const { list } = await loadExpenses(request, context, true);
      return csv(expenseRows(list), `expenses-${list.from}-to-${list.to}`);
    }
    case 'ledger': {
      const { ledger } = await loadLedger(request, context);
      return csv(
        ledgerRows(ledger),
        `ledger-${ledger.account.code}-${ledger.from}-to-${ledger.to}`,
      );
    }
    case 'trial-balance': {
      const { report } = await loadTrialBalance(request, context);
      return csv(trialBalanceRows(report), `trial-balance-${report.asOf}`);
    }
    case 'profit-loss': {
      const { report } = await loadProfitLoss(request, context);
      return csv(
        statementCsv(
          profitLossLines(report),
          report.columns.map((c) => c.label),
          profitLossExtras(report),
        ),
        `profit-and-loss-${report.from}-to-${report.to}${report.by === 'location' ? '-by-location' : ''}`,
      );
    }
    case 'balance-sheet': {
      const { report } = await loadBalanceSheet(request, context);
      return csv(
        statementCsv(
          balanceSheetLines(report),
          report.columns.map((c) => c.label),
        ),
        `balance-sheet-${report.asOf}`,
      );
    }
    case 'sales-tax': {
      const { report } = await loadSalesTax(request, context);
      return csv(salesTaxRows(report), `sales-tax-${report.month}`);
    }
    case 'month-journal': {
      const { report } = await loadJournalExport(request, context);
      return csv(journalLineRows(report.lines), `journal-lines-${report.month}`);
    }
    case 'quickbooks': {
      // QuickBooks Online takes 1 000 rows a file: a long month comes in parts (`?part=2`).
      const { report } = await loadJournalExport(request, context);
      const files = quickBooksFiles(report.lines, report.currency);
      const part = Number(new URL(request.url).searchParams.get('part') ?? '1');
      const file = files[part - 1];
      if (!file) throw new Response('Not found', { status: 404 });
      return csv(
        file,
        `quickbooks-${report.month}${files.length > 1 ? `-part-${part}-of-${files.length}` : ''}`,
      );
    }
    default:
      throw new Response('Not found', { status: 404 });
  }
}
