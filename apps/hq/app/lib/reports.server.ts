import type { InventoryReport, Location } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { rangeOf, tabOf } from './reports';
import { readLocationId } from './session.server';

/** The selected location (or the first one) and its report for the range. */
export async function loadReport(request: Request, context: Ctx) {
  const url = new URL(request.url);
  const range = rangeOf(url.searchParams.get('range'));
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location first', { status: 404 });
  const report = await apiOrThrow<InventoryReport>(
    context,
    `/locations/${location.id}/inventory-report?range=${range}`,
  );
  return { report, location, tab: tabOf(url.searchParams.get('tab')) };
}
