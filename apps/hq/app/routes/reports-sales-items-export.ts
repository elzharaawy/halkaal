import { csvOf, itemRows } from '../lib/sales-report';
import { loadSalesItems } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-items-export';

/** Sales by item as CSV (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadSalesItems(request, context);
  return new Response(csvOf(itemRows(report)), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="sales-by-item-${report.from}-to-${report.to}.csv"`,
    },
  });
}
