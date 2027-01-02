import type {
  Location,
  StockCatalogue,
  StockLevels,
  StoragePlaces,
  Suppliers,
} from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The business whose stock HQ is showing: `?location=` (a link for one venue), the selected location's, or the first's. */
export async function loadInventoryContext(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const asked = new URL(request.url).searchParams.get('location');
  const saved = await readLocationId(request);
  const location =
    locations.find((l) => l.id === asked) ?? locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location first', { status: 404 });
  const businessId = location.businessId;
  const catalogue = await apiOrThrow<StockCatalogue>(
    context,
    `/businesses/${businessId}/stock-items`,
  );
  const suppliers = await apiOrThrow<Suppliers>(context, `/businesses/${businessId}/suppliers`);
  const levels = await apiOrThrow<StockLevels>(context, `/locations/${location.id}/stock-levels`);
  return {
    businessId,
    businessName: location.businessName,
    locationId: location.id,
    locationName: location.name,
    locationKind: location.kind,
    /** The business's other locations (where stock can be sent). */
    otherLocations: locations
      .filter((l) => l.businessId === businessId && l.id !== location.id && l.kind === 'venue')
      .map((l) => ({ id: l.id, name: l.name })),
    /** The business's locations that can hold stock. */
    venues: locations
      .filter((l) => l.businessId === businessId && l.kind === 'venue')
      .map((l) => ({ id: l.id, name: l.name })),
    levels: levels.levels,
    /** The location's first count is posted: an item without a level has none left. */
    counted: levels.counted,
    timezone: location.timezone,
    items: catalogue.items,
    categories: catalogue.categories,
    suppliers: suppliers.suppliers,
  };
}

/** The storage places of the location shown; null for a head office, which keeps no stock. */
export async function loadPlaces(
  context: Ctx,
  at: { locationId: string; locationKind: Location['kind'] },
): Promise<StoragePlaces | null> {
  if (at.locationKind !== 'venue') return null;
  return apiOrThrow<StoragePlaces>(context, `/locations/${at.locationId}/storage-places`);
}
