import { inventoryParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadReport } from '../lib/reports.server';
import type { Route } from './+types/reports-inventory-export';

/** The open tab of the inventory reports as a file (same rows as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, location, tab } = await loadReport(request, context);
  return reportDownload(request, context, {
    ...inventoryParts(report, tab, location.name),
    businessId: location.businessId,
    locationId: location.id,
    fileName: `inventory-${tab}-${report.fromDay}-to-${report.toDay}`,
  });
}
