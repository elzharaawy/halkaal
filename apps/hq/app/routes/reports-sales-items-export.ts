import { itemTables } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadSalesItems } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-items-export';

/** Sales by item as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId, category } = await loadSalesItems(request, context);
  const only = report.categories.find((c) => c.id === category);
  return reportDownload(request, context, {
    ...rangeParts(
      'Sales by item',
      report,
      itemTables(report),
      only ? [`Category: ${only.name}`] : [],
    ),
    businessId: report.businessId,
    locationId,
    fileName: `sales-by-item-${report.from}-to-${report.to}`,
  });
}
