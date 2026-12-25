import { labourTables, type LabourReport } from '@tably/domain';
import { rangeParts } from '@tably/report-files';
import { reportDownload } from '../lib/report-file.server';
import { loadOperations } from '../lib/sales-report.server';
import type { Route } from './+types/reports-labour-export';

/** The labour report as a file, for the page's range and location. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, locationId } = await loadOperations<LabourReport>(
    request,
    context,
    'labour-report',
  );
  return reportDownload(request, context, {
    ...rangeParts('Labour', report, labourTables(report)),
    businessId: report.businessId,
    locationId,
    fileName: `labour-${report.from}-to-${report.to}`,
  });
}
