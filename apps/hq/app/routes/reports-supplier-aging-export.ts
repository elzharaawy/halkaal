import { supplierPaymentsTables } from '@tably/domain';
import { rangeParts, supplierAgingParts } from '@tably/report-files';
import { loadSupplierDebts } from '../lib/debts.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/reports-supplier-aging-export';

/** Supplier bills by age, or the payments made, as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const d = await loadSupplierDebts(request, context);
  if (d.tab === 'age')
    return reportDownload(request, context, {
      ...supplierAgingParts(d.report),
      businessId: d.report.businessId,
      locationId: d.locationId,
      fileName: `supplier-bills-by-age-${d.report.asOf}`,
    });
  const { report, supplier } = d;
  const filters = supplier
    ? [`Supplier: ${report.choices.find((s) => s.id === supplier)?.name ?? 'one supplier'}`]
    : [];
  return reportDownload(request, context, {
    ...rangeParts('Payments to suppliers', report, supplierPaymentsTables(report), filters),
    businessId: report.businessId,
    locationId: d.locationId,
    fileName: `supplier-payments-${report.from}-to-${report.to}`,
  });
}
