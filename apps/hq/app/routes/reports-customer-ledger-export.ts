import { customerLedgerTables } from '@tably/domain';
import { periodText, WHOLE_BUSINESS } from '@tably/report-files';
import { loadCustomerLedger } from '../lib/debts.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/reports-customer-ledger-export';

/** The customer ledger as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadCustomerLedger(request, context);
  return reportDownload(request, context, {
    title: 'Customer ledger',
    location: WHOLE_BUSINESS,
    period: periodText(report.from, report.to),
    tables: customerLedgerTables(report),
    businessId: report.businessId,
    fileName: `customer-ledger-${report.from}-to-${report.to}`,
  });
}
