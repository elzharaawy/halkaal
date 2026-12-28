import { writeOffTables } from '@tably/domain';
import { periodText, WHOLE_BUSINESS } from '@tably/report-files';
import { loadWriteOffs } from '../lib/debts.server';
import { reportDownload } from '../lib/report-file.server';
import type { Route } from './+types/reports-write-offs-export';

/** The write-off register as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadWriteOffs(request, context);
  return reportDownload(request, context, {
    title: 'Write-off register',
    location: WHOLE_BUSINESS,
    period: periodText(report.from, report.to),
    tables: writeOffTables(report),
    businessId: report.businessId,
    fileName: `write-offs-${report.from}-to-${report.to}`,
  });
}
