import { transferTables } from '@tably/domain';
import { periodText, WHOLE_BUSINESS } from '@tably/report-files';
import { loadTransfers } from '../lib/debts.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/reports-credit-transfers-export';

/** Debts moved to somebody else as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadTransfers(request, context);
  return reportDownload(request, context, {
    title: 'Credit transfers',
    location: WHOLE_BUSINESS,
    period: periodText(report.from, report.to),
    tables: transferTables(report),
    businessId: report.businessId,
    fileName: `credit-transfers-${report.from}-to-${report.to}`,
  });
}
