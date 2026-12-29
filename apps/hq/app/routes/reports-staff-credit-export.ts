import { staffCreditTables } from '@tably/domain';
import { periodText, WHOLE_BUSINESS } from '@tably/report-files';
import { loadStaffCreditReport } from '../lib/debts.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/reports-staff-credit-export';

/** The staff credit report as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadStaffCreditReport(request, context);
  return reportDownload(request, context, {
    title: 'Staff credit',
    location: WHOLE_BUSINESS,
    period: periodText(report.from, report.to),
    tables: staffCreditTables(report),
    businessId: report.businessId,
    fileName: `staff-credit-${report.from}-to-${report.to}`,
  });
}
