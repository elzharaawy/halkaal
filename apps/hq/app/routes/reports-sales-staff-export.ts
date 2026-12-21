import { csvOf, staffRows } from '../lib/sales-report';
import { loadSalesStaff } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-staff-export';

/** Sales by staff as CSV (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadSalesStaff(request, context);
  return new Response(csvOf(staffRows(report)), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="sales-by-staff-${report.from}-to-${report.to}.csv"`,
    },
  });
}
