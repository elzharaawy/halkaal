import type { BusinessMenu, Location } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The business whose menu HQ is editing: the selected location's, else the first one's. */
export async function loadMenuContext(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location before building a menu', { status: 404 });
  const menu = await apiOrThrow<BusinessMenu>(context, `/businesses/${location.businessId}/menu`);
  return { menu, businessId: location.businessId, businessName: location.businessName, locations };
}
