import { sectionTables, type SectionReport } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadOperations } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-sections-export';

/** Revenue by section as a file (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId } = await loadOperations<SectionReport>(
    request,
    context,
    'sales-sections',
  );
  return reportDownload(request, context, {
    ...rangeParts('Revenue by section', report, sectionTables(report)),
    businessId: report.businessId,
    locationId,
    fileName: `revenue-by-section-${report.from}-to-${report.to}`,
  });
}
