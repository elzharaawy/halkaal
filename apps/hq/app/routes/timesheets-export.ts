import { timesheetRows } from '../lib/timesheets';
import { loadTimesheets } from '../lib/timesheets.server';
import type { Route } from './+types/timesheets-export';

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The timesheets page as CSV (same location and period). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const sheets = await loadTimesheets(request, context);
  if (!sheets.period) throw new Response('No pay period', { status: 404 });
  const csv = timesheetRows(sheets)
    .map((row) => row.map(cell).join(','))
    .join('\r\n');
  return new Response(`\uFEFF${csv}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="timesheets-${sheets.period.startsOn}-to-${sheets.period.endsOn}.csv"`,
    },
  });
}
