import { METHOD_LABEL, paymentTables } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadPayments } from '../lib/sales-report.server';
import type { Route } from './+types/reports-payments-export';

/** Every payment and refund the page's filters leave, as a file. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId, kind, method, staff } = await loadPayments(request, context, true);
  const filters = [
    kind ? `Kind: ${kind === 'refund' ? 'Refunds' : 'Payments'}` : null,
    method ? `Method: ${METHOD_LABEL[method as keyof typeof METHOD_LABEL] ?? method}` : null,
    staff ? `Staff: ${report.staff.find((s) => s.id === staff)?.name ?? 'one person'}` : null,
  ].filter((f): f is string => f !== null);
  return reportDownload(request, context, {
    ...rangeParts('Payments', report, paymentTables(report), filters),
    businessId: report.businessId,
    locationId,
    fileName: `payments-${report.from}-to-${report.to}`,
  });
}
