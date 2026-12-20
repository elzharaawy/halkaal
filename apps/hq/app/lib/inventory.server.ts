import type { Location, StockCatalogue, Suppliers } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { readLocationId } from './session.server';

/** The business whose stock HQ is showing: the selected location's, else the first one's. */
export async function loadInventoryContext(request: Request, context: Ctx) {
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location first', { status: 404 });
  const businessId = location.businessId;
  const catalogue = await apiOrThrow<StockCatalogue>(
    context,
    `/businesses/${businessId}/stock-items`,
  );
  const suppliers = await apiOrThrow<Suppliers>(context, `/businesses/${businessId}/suppliers`);
  return {
    businessId,
    businessName: location.businessName,
    items: catalogue.items,
    suppliers: suppliers.suppliers,
  };
}
