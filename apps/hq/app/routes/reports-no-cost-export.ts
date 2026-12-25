import { itemsWithoutCostParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadItemsWithoutCost } from '../lib/sales-report.server';
import type { Route } from './+types/reports-no-cost-export';

/** Items without a cost at the location shown, as a file. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId } = await loadItemsWithoutCost(request, context);
  return reportDownload(request, context, {
    ...itemsWithoutCostParts(report),
    businessId: report.businessId,
    locationId,
    fileName: `items-without-cost-${report.day}`,
  });
}
