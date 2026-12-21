import { csvOf } from '../lib/sales-report';
import { journalRows, ledgerRows, salesTaxRows, trialBalanceRows } from '../lib/finance';
import {
  loadBalanceSheet,
  loadJournal,
  loadLedger,
  loadProfitLoss,
  loadSalesTax,
  loadTrialBalance,
} from '../lib/finance.server';
import {
  balanceSheetLines,
  profitLossExtras,
  profitLossLines,
  statementCsv,
} from '../lib/statements';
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
 * (`/finance/export/journal|ledger|trial-balance|profit-loss|balance-sheet|sales-tax`).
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
    default:
      throw new Response('Not found', { status: 404 });
  }
}
