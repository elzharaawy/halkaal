import { reportRows } from '../lib/reports';
import { loadReport } from '../lib/reports.server';
import type { Route } from './+types/reports-inventory-export';

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The open tab of the inventory reports as CSV (same rows as the page). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, location, tab } = await loadReport(request, context);
  const csv = reportRows(report, tab)
    .map((row) => row.map(cell).join(','))
    .join('\r\n');
  const name = `inventory-${tab}-${report.fromDay}-to-${report.toDay}.csv`;
  return new Response(`\uFEFF${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'x-location': encodeURIComponent(location.name),
    },
  });
}
