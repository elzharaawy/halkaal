import { customerStatementTables } from '@tably/domain';
import { periodText, WHOLE_BUSINESS } from '@tably/report-files';
import { loadStatement } from '../lib/debts.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/customer-statement-export';

/** A customer's statement to print or save, under the business's name and logo. */
export async function loader({ request, context, params }: Route.LoaderArgs) {
  const { report } = await loadStatement(request, context, params.customerId);
  return reportDownload(request, context, {
    title: `Statement: ${report.customer.name}`,
    location: WHOLE_BUSINESS,
    period: periodText(report.from, report.to),
    tables: customerStatementTables(report),
    businessId: report.businessId,
    fileName: `statement-${report.from}-to-${report.to}`,
  });
}
