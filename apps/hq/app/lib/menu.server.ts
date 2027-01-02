import type { BusinessMenu, Location, RecipeCosts } from '@tably/domain';
import { api, apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The business whose menu HQ is editing: the selected location's, else the first one's. */
export async function loadMenuContext(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location before building a menu', { status: 404 });
  const menu = await apiOrThrow<BusinessMenu>(context, `/businesses/${location.businessId}/menu`);
  return {
    menu,
    businessId: location.businessId,
    businessName: location.businessName,
    locationId: location.id,
    locations,
  };
}

/** Cost of one portion of each item with a recipe at the location; empty without `inventory:view`. */
export async function loadRecipeCosts(context: Ctx, businessId: string, locationId: string) {
  const res = await api<RecipeCosts>(
    context,
    `/businesses/${businessId}/recipe-costs?locationId=${locationId}`,
  );
  return res.ok && res.data ? res.data.items : [];
}
