import type { Location } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The venue a page about one location works on: the selected one, else the first (never a head office). */
export async function loadVenue(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const venues = locations.filter((l) => l.kind === 'venue');
  const venue = venues.find((l) => l.id === saved) ?? venues[0];
  if (!venue) throw new Response('Add a location first', { status: 404 });
  return { id: venue.id, name: venue.name, timezone: venue.timezone };
}

/** The selected venue (or the first) and the other venues of its business. */
export async function loadVenueList(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const all = locations.filter((l) => l.kind === 'venue');
  const venue = all.find((l) => l.id === saved) ?? all[0];
  if (!venue) throw new Response('Add a location first', { status: 404 });
  return {
    venue: { id: venue.id, name: venue.name, businessId: venue.businessId },
    venues: all
      .filter((l) => l.businessId === venue.businessId)
      .map((l) => ({ id: l.id, name: l.name })),
  };
}
