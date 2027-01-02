import { staffTables } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadSalesStaff } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-staff-export';

/** Sales by staff as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId } = await loadSalesStaff(request, context);
  return reportDownload(request, context, {
    ...rangeParts('Sales by staff', report, staffTables(report)),
    businessId: report.businessId,
    locationId,
    fileName: `sales-by-staff-${report.from}-to-${report.to}`,
  });
}
