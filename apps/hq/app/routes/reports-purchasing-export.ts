import { purchasingSpendTables } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadPurchasingSpend } from '../lib/sales-report.server';
import type { Route } from './+types/reports-purchasing-export';

/** Purchasing spend as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, supplier, locationId } = await loadPurchasingSpend(request, context);
  const filters = supplier
    ? [`Supplier: ${report.choices.find((s) => s.id === supplier)?.name ?? 'one supplier'}`]
    : [];
  return reportDownload(request, context, {
    ...rangeParts('Purchasing spend', report, purchasingSpendTables(report), filters),
    businessId: report.businessId,
    locationId,
    fileName: `purchasing-spend-${report.from}-to-${report.to}`,
  });
}
