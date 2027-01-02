import type { Location } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The business HQ is looking at (the selected location's) and its venues, for the staff and pay pages. */
export async function staffBusiness(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const anchor = locations.find((l) => l.id === saved) ?? locations[0];
  if (!anchor) throw new Response('Add a location first', { status: 404 });
  return {
    businessId: anchor.businessId,
    locationId: anchor.id,
    venues: locations
      .filter((l) => l.businessId === anchor.businessId && l.kind === 'venue')
      .map((l) => ({ id: l.id, name: l.name })),
  };
}
