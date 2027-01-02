import { salesTables } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadSalesReport } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-export';

/** The sales summary as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId } = await loadSalesReport(request, context);
  return reportDownload(request, context, {
    ...rangeParts('Sales summary', report, salesTables(report)),
    businessId: report.businessId,
    locationId,
    fileName: `sales-${report.from}-to-${report.to}`,
  });
}
