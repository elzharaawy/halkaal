import {
  assetTables,
  expenseTables,
  journalLineTables,
  journalSourceLabel,
  monthLabel,
  quickBooksFiles,
  rawCsv,
} from '@tably/domain';
import {
  balanceSheetParts,
  cashFlowParts,
  dayText,
  periodText,
  profitLossParts,
  salesTaxParts,
  WHOLE_BUSINESS,
} from '@tably/report-files';
import { loadAssetRegister } from '../lib/assets.server';
import { journalTables, ledgerTables, trialBalanceTables } from '../lib/finance';
import {
  loadBalanceSheet,
  loadCashFlow,
  loadChart,
  loadEveryEntry,
  loadExpenses,
  loadJournalExport,
  loadLedger,
  loadProfitLoss,
  loadSalesTax,
  loadTrialBalance,
} from '../lib/finance.server';
import { download, reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/finance-export';

const placeOf = (f: { locationId: string; choices: readonly { id: string; name: string }[] }) =>
  f.choices.find((l) => l.id === f.locationId)?.name ?? WHOLE_BUSINESS;

/**
 * The finance pages as files, with the page's own query
 * (`/finance/export/expenses|journal|ledger|trial-balance|profit-loss|balance-sheet|cash-flow|sales-tax|month-journal|assets`), and the
 * CSV QuickBooks Online imports (`quickbooks`).
 */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  switch (params.report) {
    case 'journal': {
      const { journal: j, ...f } = await loadEveryEntry(request, context);
      const account = f.account
        ? (await loadChart(context, f.businessId)).accounts.find((a) => a.id === f.account)
        : null;
      return reportDownload(request, context, {
        title: 'Journal',
        location: placeOf(f),
        period: periodText(j.from, j.to),
        filters: [
          ...(f.search ? [`Search: ${f.search}`] : []),
          ...(account ? [`Account: ${account.code} ${account.name}`] : []),
        ],
        tables: journalTables(j),
        businessId: f.businessId,
        locationId: f.locationId,
        fileName: `journal-${j.from}-to-${j.to}`,
      });
    }
    case 'expenses': {
      const { list, category, source, ...f } = await loadExpenses(request, context, true);
      return reportDownload(request, context, {
        title: 'Expenses',
        location: placeOf(f),
        period: periodText(list.from, list.to),
        filters: [
          ...(category
            ? [`Category: ${list.categories.find((c) => c.id === category)?.name ?? 'one'}`]
            : []),
          ...(source ? [`Source: ${journalSourceLabel(source)}`] : []),
        ],
        tables: expenseTables(list),
        businessId: f.businessId,
        locationId: f.locationId,
        fileName: `expenses-${list.from}-to-${list.to}`,
      });
    }
    case 'assets': {
      const { register, ...f } = await loadAssetRegister(request, context);
      return reportDownload(request, context, {
        title: 'Fixed assets',
        location: placeOf(f),
        period: `As of ${dayText(register.asOf)}`,
        tables: assetTables(register),
        businessId: f.businessId,
        locationId: f.locationId,
        fileName: `fixed-assets-${register.asOf}`,
      });
    }
    case 'ledger': {
      const { ledger, ...f } = await loadLedger(request, context, true);
      return reportDownload(request, context, {
        title: 'General ledger',
        location: placeOf(f),
        period: periodText(ledger.from, ledger.to),
        filters: [`Account: ${ledger.account.code} ${ledger.account.name}`],
        notes: ledger.omitted
          ? [
              `The ${ledger.omitted.toLocaleString('en-US')} oldest lines are left out: choose fewer days to see them`,
            ]
          : [],
        tables: ledgerTables(ledger),
        businessId: f.businessId,
        locationId: f.locationId,
        fileName: `ledger-${ledger.account.code}-${ledger.from}-to-${ledger.to}`,
      });
    }
    case 'trial-balance': {
      const { report, ...f } = await loadTrialBalance(request, context);
      return reportDownload(request, context, {
        title: 'Trial balance',
        location: placeOf(f),
        period: `As of ${dayText(report.asOf)}`,
        tables: trialBalanceTables(report),
        businessId: f.businessId,
        locationId: f.locationId,
        fileName: `trial-balance-${report.asOf}`,
      });
    }
    case 'profit-loss': {
      const { report, by, ...f } = await loadProfitLoss(request, context);
      // By location every location has its column, whatever the location select says.
      const byLocation = by === 'location';
      return reportDownload(request, context, {
        ...profitLossParts(report, byLocation ? WHOLE_BUSINESS : placeOf(f)),
        businessId: f.businessId,
        locationId: byLocation ? 'all' : f.locationId,
        fileName: `profit-and-loss-${report.from}-to-${report.to}${byLocation ? '-by-location' : ''}`,
      });
    }
    case 'balance-sheet': {
      const { report, businessId } = await loadBalanceSheet(request, context);
      return reportDownload(request, context, {
        ...balanceSheetParts(report),
        businessId,
        fileName: `balance-sheet-${report.asOf}`,
      });
    }
    case 'cash-flow': {
      const { report, ...f } = await loadCashFlow(request, context);
      return reportDownload(request, context, {
        ...cashFlowParts(report),
        businessId: f.businessId,
        locationId: f.locationId,
        fileName: `cash-flow-${report.from}-to-${report.to}`,
      });
    }
    case 'sales-tax': {
      const { report } = await loadSalesTax(request, context);
      return reportDownload(request, context, {
        ...salesTaxParts(report),
        businessId: report.businessId,
        fileName: `sales-tax-${report.month}`,
      });
    }
    case 'month-journal': {
      const { report } = await loadJournalExport(request, context);
      return reportDownload(request, context, {
        title: 'Journal lines',
        location: WHOLE_BUSINESS,
        period: monthLabel(report.month),
        tables: journalLineTables(report.lines),
        businessId: report.businessId,
        fileName: `journal-lines-${report.month}`,
      });
    }
    case 'quickbooks': {
      // QuickBooks Online takes 1 000 rows a file: a long month comes in parts (`?part=2`).
      const { report } = await loadJournalExport(request, context);
      const files = quickBooksFiles(report.lines, report.currency);
      const part = Number(new URL(request.url).searchParams.get('part') ?? '1');
      const file = files[part - 1];
      if (!file) throw new Response('Not found', { status: 404 });
      return download(
        rawCsv(file),
        'text/csv; charset=utf-8',
        `quickbooks-${report.month}${files.length > 1 ? `-part-${part}-of-${files.length}` : ''}.csv`,
      );
    }
    default:
      throw new Response('Not found', { status: 404 });
  }
}
