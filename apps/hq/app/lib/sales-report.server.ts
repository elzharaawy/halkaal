import { tradingDay, type Location, type SalesReport } from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { rangeDays, salesRangeOf } from './sales-report';
import { readLocationId } from './session.server';

/**
 * The sales report for the page's query: `range` (chip), `from` / `to` (custom), `location` (an id or `all`, default
 * the selected location) and `compare` (`none` turns the previous period off). The days are trading days of the
 * chosen location, or of the first one for "all".
 */
export async function loadSalesReport(request: Request, context: Ctx) {
  const url = new URL(request.url);
  const q = url.searchParams;
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const anchor = locations.find((l) => l.id === (q.get('location') ?? saved)) ?? locations[0];
  if (!anchor) throw new Response('Add a location first', { status: 404 });
  const choices = locations.filter((l) => l.businessId === anchor.businessId);
  const location =
    q.get('location') === 'all' && choices.length > 1
      ? null
      : (choices.find((l) => l.id === (q.get('location') ?? saved)) ??
        (choices.length === 1 ? anchor : null));
  const range = salesRangeOf(q.get('range'));
  const today = tradingDay(new Date(), anchor.timezone, anchor.dayRolloverHour);
  const { from, to } = rangeDays(range, today, { from: q.get('from'), to: q.get('to') });
  const compare = q.get('compare') === 'none' ? 'none' : 'previous';
  const params = new URLSearchParams({ from, to, compare });
  if (location) params.set('locationId', location.id);
  const report = await apiOrThrow<SalesReport>(
    context,
    `/businesses/${anchor.businessId}/sales-summary?${params.toString()}`,
  );
  return {
    report,
    range,
    compare,
    locationId: location?.id ?? 'all',
    choices: choices.map((l) => ({ id: l.id, name: l.name })),
  };
}
