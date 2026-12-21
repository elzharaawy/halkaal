import { salesRows } from '../lib/sales-report';
import { loadSalesReport } from '../lib/sales-report.server';
import type { Route } from './+types/reports-sales-export';

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The sales summary as CSV (same query as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report } = await loadSalesReport(request, context);
  const csv = salesRows(report)
    .map((row) => row.map(cell).join(','))
    .join('\r\n');
  return new Response(`\uFEFF${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="sales-${report.from}-to-${report.to}.csv"`,
    },
  });
}
