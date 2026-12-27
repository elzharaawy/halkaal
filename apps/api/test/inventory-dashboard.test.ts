import {
  newId,
  openOrders,
  type InventoryDashboard,
  type InventoryReport,
  type PurchaseOrderSummary,
  type StockAttention,
  type StockCategories,
  type StoragePlaces,
  type SupplierBill,
} from '@tably/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

// The inventory dashboard (docs/phase-8-plan.md §7) has no sums of its own: each figure is compared with its page's API.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const { business: biz, location: loc } = ORG_A.ids;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload?: unknown,
  token = owner,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>) {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
const get = <T>(url: string): Promise<T> => ok(api('GET', url));
const post = (url: string, body: unknown) => ok(api('POST', url, body));
const dashboard = () => get<InventoryDashboard>(`/locations/${loc}/inventory-dashboard`);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const names = ['Beef', 'Hops', 'Napkins', 'Salt'] as const;
let item: Record<(typeof names)[number], string>;
let unit: Record<(typeof names)[number], string>;
let greco: string;
let vino: string;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  item = {} as typeof item;
  unit = {} as typeof unit;
  for (const [i, name] of names.entries()) {
    const made = await post(`/businesses/${biz}/stock-items`, {
      name,
      category: (['food', 'beverage', 'packaging', 'food'] as const)[i],
      baseUnit: 'g',
      ownCategory: name === 'Beef' ? 'Meats' : null,
      units: [{ name: 'Case', factorMilli: 1_000_000, isDefault: true }],
    });
    item[name] = made.id;
    unit[name] = made.units[0].id;
  }
  greco = (await post(`/businesses/${biz}/suppliers`, { name: 'Greco', paymentTermsDays: 0 })).id;
  vino = (await post(`/businesses/${biz}/suppliers`, { name: 'Vino' })).id;
});

async function order(
  supplierId: string,
  name: (typeof names)[number],
  cases: number,
  expected: string | null,
) {
  const o = await post(`/locations/${loc}/purchase-orders`, {
    supplierId,
    expectedDate: expected,
    lines: [
      {
        stockItemId: item[name],
        unitId: unit[name],
        orderedMilli: cases * 1_000,
        unitPriceMinor: 1_111,
      },
    ],
  });
  await post(`/purchase-orders/${o.id}/send`, {});
  return ok(api('GET', `/purchase-orders/${o.id}`));
}

/** Every figure, against the page it leads to. */
async function agrees() {
  const d = await dashboard();
  const { levels, counted } = await get<{
    counted: boolean;
    levels: { stockItemId: string; qtyMilli: number; valueMinor: number }[];
  }>(`/locations/${loc}/stock-levels`);
  const value = levels.reduce((s, l) => s + l.valueMinor, 0);
  expect(d.counted).toBe(counted);
  expect(d.stock).toEqual({
    valueMinor: value,
    items: levels.filter((l) => l.qtyMilli > 0).length,
  });

  const { items } = await get<{
    items: { id: string; isActive: boolean; parMilli: number | null }[];
  }>(`/businesses/${biz}/stock-items`);
  const have = (id: string) => levels.find((l) => l.stockItemId === id)?.qtyMilli;
  const low = items.filter(
    (i) =>
      i.isActive &&
      (i.parMilli ?? 0) > 0 &&
      (have(i.id) !== undefined || counted) &&
      (have(i.id) ?? 0) < i.parMilli!,
  );
  expect(d.low.count).toBe(low.length);
  expect(d.low.items.map((i) => i.stockItemId).sort()).toEqual(low.map((i) => i.id).sort());
  for (const i of d.low.items) expect(i.qtyMilli).toBe(have(i.stockItemId) ?? 0);
  expect((await get<{ lowStock: number }>(`/me/nav-counts?locationId=${loc}`)).lowStock).toBe(
    low.length,
  );

  const { bills } = await get<{ bills: SupplierBill[] }>(`/locations/${loc}/supplier-bills`);
  const unpaid = bills.filter((b) => b.balanceMinor > 0);
  expect(d.suppliers).toMatchObject({
    owedMinor: bills.reduce((s, b) => s + b.balanceMinor, 0),
    unpaid: unpaid.length,
    overdue: bills.filter((b) => b.status === 'overdue').length,
  });
  expect(d.suppliers.most.reduce((s, x) => s + x.owedMinor, 0)).toBe(d.suppliers.owedMinor);

  const { orders } = await get<{ orders: PurchaseOrderSummary[] }>(
    `/locations/${loc}/purchase-orders`,
  );
  const zone = 'Europe/London';
  const o = openOrders(
    orders,
    new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()),
  );
  expect(d.orders).toMatchObject({
    open: o.open.length,
    totalMinor: o.totalMinor,
    arriving: o.arriving.length,
    overdue: o.overdue.length,
  });
  expect(d.orders.next.map((x) => x.id)).toEqual(o.open.map((x) => x.id));

  const cats = await get<StockCategories>(`/businesses/${biz}/stock-categories?locationId=${loc}`);
  for (const c of d.categories)
    expect(c.valueMinor).toBe(
      c.id === null ? cats.none.valueMinor : cats.categories.find((x) => x.id === c.id)!.valueMinor,
    );
  expect(d.categories.reduce((s, c) => s + c.valueMinor, 0)).toBe(value);
  const { places } = await get<StoragePlaces>(`/locations/${loc}/storage-places`);
  expect(d.places).toEqual(
    places.map((p) => ({ id: p.id, name: p.name, kind: p.kind, valueMinor: p.valueMinor })),
  );
  expect(d.places.reduce((s, p) => s + p.valueMinor, 0)).toBe(value);

  const a = await get<StockAttention>(`/locations/${loc}/stock-attention`);
  expect(d.attention).toEqual({
    noRecipe: a.noRecipe.length,
    failed: a.failed.length,
    below: a.negative.length,
  });
  const { reconciliation } = await get<{ reconciliation: unknown }>(
    `/locations/${loc}/stock-reconciliation`,
  );
  expect(d.reconciliation).toEqual(reconciliation);
  if (counted) {
    const report = await get<InventoryReport>(`/locations/${loc}/inventory-report?range=7d`);
    expect(report.items.reduce((s, i) => s + i.valueMinor, 0)).toBe(value);
  }
  return d;
}

describe('the inventory dashboard', () => {
  it('shows what its pages show, through a first count, deliveries, waste, a payment and a move', async () => {
    // nothing yet
    const empty = await agrees();
    expect(empty).toMatchObject({
      counted: false,
      stock: { valueMinor: 0, items: 0 },
      low: { count: 0 },
    });

    // par levels: nothing is low until the shelves are counted
    for (const [name, parMilli] of [
      ['Beef', 8_000_000],
      ['Hops', 1_000_000],
      ['Salt', 500_000],
    ] as const)
      await ok(api('PATCH', `/stock-items/${item[name]}`, { parMilli }));
    expect((await agrees()).low.count).toBe(0);

    const c = await post(`/locations/${loc}/stock-counts`, { kind: 'first' });
    const { items } = await get<{ items: { id: string; isActive: boolean }[] }>(
      `/businesses/${biz}/stock-items`,
    );
    await ok(
      api('PUT', `/stock-counts/${c.id}/lines`, {
        lines: items
          .filter((i) => i.isActive)
          .map((i) => ({
            stockItemId: i.id,
            countedMilli: i.id === item.Beef ? 4_000_000 : i.id === item.Salt ? 1_000_000 : 0,
            valueMinor: i.id === item.Beef ? 4_001 : i.id === item.Salt ? 333 : 0,
          })),
      }),
    );
    await post(`/stock-counts/${c.id}/post`, {});
    const counted = await agrees();
    expect(counted.stock).toEqual({ valueMinor: 4_334, items: 2 });
    // Hops is at 0 of its par, Beef at half: the emptiest first
    expect(counted.low.items.map((i) => i.name)).toEqual(['Hops', 'Beef']);

    // three orders: one late, one this week, one far away; one of them arrives in part and is due at once
    const late = await order(greco, 'Beef', 3, day(-2));
    await order(vino, 'Hops', 5, day(3));
    await order(vino, 'Napkins', 1, day(30));
    const far = await agrees();
    expect(far.orders).toMatchObject({ open: 3, arriving: 1, overdue: 1 });
    expect(far.orders.next[0]).toMatchObject({ id: late.id, overdue: true });
    await post(`/purchase-orders/${late.id}/receive`, {
      id: newId(),
      extraMinor: 7,
      lines: [{ poLineId: late.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 1_111 }],
    });
    // an old bill for supplies, late, and one paid in part
    const old = await post(`/locations/${loc}/supplier-bills`, {
      id: newId(),
      supplierId: vino,
      invoiceNumber: 'V-1',
      description: 'Glasses',
      billDate: day(-60),
      amountMinor: 9_900,
    });
    const billed = await agrees();
    expect(billed.suppliers).toMatchObject({ owedMinor: 1_118 + 9_900, unpaid: 2, overdue: 1 });
    expect(billed.suppliers.most.map((s) => s.name)).toEqual(['Vino', 'Greco']);
    await post(`/supplier-bills/${old.id}/payments`, {
      id: newId(),
      method: 'bank',
      amountMinor: 9_000,
    });
    expect((await agrees()).suppliers.most.map((s) => s.name)).toEqual(['Greco', 'Vino']);

    await post(`/locations/${loc}/stock-waste`, {
      stockItemId: item.Beef,
      qtyMilli: 777_000,
      reason: 'spoiled',
    });
    const before = await agrees();
    // carried to a kitchen: the same stock, the same items low
    const kitchen = (
      (await post(`/locations/${loc}/storage-places`, {
        name: 'Kitchen',
        kind: 'kitchen',
      })) as StoragePlaces
    ).places;
    await post(`/locations/${loc}/place-moves`, {
      id: newId(),
      fromPlaceId: kitchen.find((p) => p.isReceiving)!.id,
      toPlaceId: kitchen.find((p) => p.name === 'Kitchen')!.id,
      lines: [{ stockItemId: item.Beef, qtyMilli: 1_234_567 }],
    });
    const after = await agrees();
    expect(after.stock).toEqual(before.stock);
    expect(after.low).toEqual(before.low);
    expect(after.places.map((p) => p.valueMinor > 0)).toEqual([true, true]);
    await post(`/locations/${loc}/stock-reconciliations`, {});
    expect((await agrees()).reconciliation).toMatchObject({ ok: true });
  });

  it('is for people who may see it, at their own venue', async () => {
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect(
      (await api('GET', `/locations/${loc}/inventory-dashboard`, undefined, other)).statusCode,
    ).toBe(404);
    const office = await post('/locations', {
      businessId: biz,
      name: 'Office',
      timezone: 'Europe/London',
      kind: 'head_office',
    });
    const r = await api('GET', `/locations/${office.id}/inventory-dashboard`);
    expect(r.json().error?.code).toBe('HEAD_OFFICE');
  });
});
