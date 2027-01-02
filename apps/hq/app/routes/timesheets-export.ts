import { rawCsv } from '@tably/domain';
import { timesheetRows } from '../lib/timesheets';
import { loadTimesheets } from '../lib/timesheets.server';
import type { Route } from './+types/timesheets-export';

/** The timesheets page as CSV (same location and period). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const sheets = await loadTimesheets(request, context);
  if (!sheets.period) throw new Response('No pay period', { status: 404 });
  return new Response(rawCsv(timesheetRows(sheets)), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="timesheets-${sheets.period.startsOn}-to-${sheets.period.endsOn}.csv"`,
    },
  });
}
