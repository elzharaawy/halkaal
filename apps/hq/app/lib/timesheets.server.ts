import type { Location, Timesheets } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The venue whose timesheets HQ shows: the selected location when it is a venue, else the first venue. */
export async function timesheetVenue(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const venues = locations.filter((l) => l.kind === 'venue');
  const saved = await readLocationId(request);
  const venue = venues.find((l) => l.id === saved) ?? venues[0];
  if (!venue) throw new Response('Add a location first', { status: 404 });
  return venue;
}

/** A location's timesheets for the period in the URL (`?period=`), else the current one. */
export async function loadTimesheets(request: Request, context: Ctx) {
  const venue = await timesheetVenue(request, context);
  const periodId = new URL(request.url).searchParams.get('period');
  return apiOrThrow<Timesheets>(context, `/locations/${venue.id}/timesheets`, {
    query: { periodId },
  });
}
