import {
  PAYMENTS_MAX_LIMIT,
  tradingDay,
  type ItemsWithoutCost,
  type LiveShifts,
  type Location,
  type OrderList,
  type PaymentList,
  type PurchasingSpend,
  type SalesItemsReport,
  type SalesReport,
  type SalesStaffReport,
  type TransferList,
} from '@tably/domain';
import { apiOrThrow, type Ctx } from './api.server';
import { refuseToPrint } from './report-file.server';
import { rangeDays, salesRangeOf } from './sales-report';
import { readLocationId } from './session.server';

/**
 * What a sales report page asks for: `range` (chip), `from` / `to` (custom), `location` (an id or `all`; default the
 * selected location, or all when none is selected) and `compare` (`none` turns the previous period off). The days
 * are trading days of the chosen location, or of the first one for "all".
 */
export async function salesQuery(request: Request, context: Ctx) {
  const q = new URL(request.url).searchParams;
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const wanted = q.get('location') ?? (await readLocationId(request));
  const anchor = locations.find((l) => l.id === wanted) ?? locations[0];
  if (!anchor) throw new Response('Add a location first', { status: 404 });
  const choices = locations.filter((l) => l.businessId === anchor.businessId);
  const location = choices.length === 1 ? anchor : (choices.find((l) => l.id === wanted) ?? null);
  const range = salesRangeOf(q.get('range'));
  const today = tradingDay(new Date(), anchor.timezone, anchor.dayRolloverHour);
  const { from, to } = rangeDays(range, today, { from: q.get('from'), to: q.get('to') });
  const api = new URLSearchParams({ from, to });
  if (location) api.set('locationId', location.id);
  return {
    businessId: anchor.businessId,
    api,
    query: q,
    range,
    locationId: location?.id ?? 'all',
    choices: choices.map((l) => ({ id: l.id, name: l.name })),
  };
}

/** The sales summary (`/reports/sales`). */
export async function loadSalesReport(request: Request, context: Ctx) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const compare = query.get('compare') === 'none' ? 'none' : 'previous';
  api.set('compare', compare);
  const report = await apiOrThrow<SalesReport>(
    context,
    `/businesses/${businessId}/sales-summary?${api.toString()}`,
  );
  return { report, compare, ...rest };
}

/** Sales by item (`/reports/sales/items`), optionally one menu category. */
export async function loadSalesItems(request: Request, context: Ctx) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const category = query.get('category');
  if (category) api.set('categoryId', category);
  const report = await apiOrThrow<SalesItemsReport>(
    context,
    `/businesses/${businessId}/sales-items?${api.toString()}`,
  );
  return { report, category: category ?? 'all', ...rest };
}

/** Sales by staff (`/reports/sales/staff`). */
export async function loadSalesStaff(request: Request, context: Ctx) {
  const { businessId, api, query: _query, ...rest } = await salesQuery(request, context);
  const report = await apiOrThrow<SalesStaffReport>(
    context,
    `/businesses/${businessId}/sales-staff?${api.toString()}`,
  );
  return { report, ...rest };
}

/** An operations report (`covers`, `kitchen-times`, `voids-refunds`, `complimentary`, `table-orders-report`) for the page's range and location. */
export async function loadOperations<T>(request: Request, context: Ctx, report: string) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const data = await apiOrThrow<T>(
    context,
    `/businesses/${businessId}/${report}?${api.toString()}`,
  );
  return { report: data, kind: query.get('kind'), ...rest };
}

export const offsetOf = (query: URLSearchParams) =>
  String(Math.max(0, Number(query.get('offset')) || 0));

/** The payments list (`/reports/payments`): one page of it, or for an export every row. */
export async function loadPayments(request: Request, context: Ctx, every = false) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const kind = query.get('kind') || null;
  const method = query.get('method') || null;
  const staff = query.get('staff') || null;
  const check = query.get('check') || null;
  if (kind) api.set('kind', kind);
  if (method) api.set('method', method);
  if (staff) api.set('membershipId', staff);
  if (check) api.set('check', check);
  const page = (offset: string) => {
    api.set('offset', offset);
    return apiOrThrow<PaymentList>(context, `/businesses/${businessId}/payments?${api.toString()}`);
  };
  if (every) api.set('limit', String(PAYMENTS_MAX_LIMIT));
  const report = await page(every ? '0' : offsetOf(query));
  if (every) refuseToPrint(request, report.total);
  while (every && report.rows.length < report.total) {
    const next = await page(String(report.rows.length));
    if (next.rows.length === 0) break;
    report.rows.push(...next.rows);
  }
  return { report, kind, method, staff, check, ...rest };
}

/** Every order (`/orders`), one page of them. */
export async function loadOrderList(request: Request, context: Ctx) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const filters = {
    status: query.get('status') || null,
    type: query.get('type') || null,
    channel: query.get('channel') || null,
    membershipId: query.get('staff') || null,
    q: query.get('q')?.trim() || null,
  };
  for (const [k, v] of Object.entries(filters)) if (v) api.set(k, v);
  api.set('offset', offsetOf(query));
  const list = await apiOrThrow<OrderList>(
    context,
    `/businesses/${businessId}/orders?${api.toString()}`,
  );
  return { list, filters, ...rest };
}

/** Past stock transfers (`/inventory/transfers`), one page of them. */
export async function loadTransfers(request: Request, context: Ctx) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const direction = rest.locationId === 'all' ? null : query.get('direction') || null;
  const q = query.get('q')?.trim() || null;
  if (direction) api.set('direction', direction);
  if (q) api.set('q', q);
  api.set('offset', offsetOf(query));
  const list = await apiOrThrow<TransferList>(
    context,
    `/businesses/${businessId}/stock-transfers?${api.toString()}`,
  );
  return { list, direction, q, ...rest };
}

/** What was bought (`/reports/purchasing`), from one supplier or all. */
export async function loadPurchasingSpend(request: Request, context: Ctx) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  const supplier = query.get('supplier') || null;
  if (supplier) api.set('supplierId', supplier);
  const report = await apiOrThrow<PurchasingSpend>(
    context,
    `/businesses/${businessId}/purchasing-spend?${api.toString()}`,
  );
  return { report, supplier, ...rest };
}

/** What has no cost at one location (`/reports/items-without-cost`): `?location=`, else the selected one. */
export async function loadItemsWithoutCost(request: Request, context: Ctx) {
  const { businessId, choices, locationId } = await salesQuery(request, context);
  const id = locationId === 'all' ? choices[0]!.id : locationId;
  const report = await apiOrThrow<ItemsWithoutCost>(context, `/locations/${id}/items-without-cost`);
  return { report, businessId, locationId: id, choices };
}

/** Live shifts (`/shifts`). */
export async function loadShifts(request: Request, context: Ctx) {
  const { businessId, api, query, ...rest } = await salesQuery(request, context);
  api.set('offset', offsetOf(query));
  const live = await apiOrThrow<LiveShifts>(
    context,
    `/businesses/${businessId}/live-shifts?${api.toString()}`,
  );
  return { live, from: api.get('from')!, to: api.get('to')!, ...rest };
}
