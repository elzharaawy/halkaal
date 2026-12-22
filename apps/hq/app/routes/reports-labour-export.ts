import { csvOf, labourRows, type LabourReport } from '@tably/domain';
import { loadOperations } from '../lib/sales-report.server';
import type { Route } from './+types/reports-labour-export';

/** The labour report as CSV, for the page's range and location. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadOperations<LabourReport>(request, context, 'labour-report');
  return new Response(csvOf(labourRows(report)), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="labour-${report.from}-to-${report.to}.csv"`,
    },
  });
}
