import { newId, type Dashboard } from '@tably/domain';
import { zonedInstant } from '@tably/pos-core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { dashboardSales, planOf } from '../src/reports/dashboard';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// HQ's dashboard: the sales report's own figures, compared with the same weekday up to the same time on each location's
// clock, and the states of a new business, a closed day and a silent Relay.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let db: Db;
let ownerDb: Db;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const c = createDb(process.env.DATABASE_URL!);
  const o = createDb(process.env.DATABASE_OWNER_URL!);
  db = c.db;
  ownerDb = o.db;
  closeDb = async () => {
    await c.pool.end();
    await o.pool.end();
  };
});
afterAll(async () => {
  await ctx.app.close();
  await closeDb();
});

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const RATE = 88_750;

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const post = async (path: string, body: unknown, token = owner) =>
  ok(await api('POST', path, token, body), 201);

let m: { pizza: string; wine: string; pizzaCat: string; wineCat: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: RATE });
  const pizzaCat = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  const wineCat = await post(`/businesses/${biz}/menu-categories`, { name: 'Wine' });
  const item = async (categoryId: string, name: string, basePriceMinor: number) =>
    (
      await post(`/businesses/${biz}/menu-items`, {
        categoryId,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        modifierGroupIds: [],
      })
    ).id as string;
  m = {
    pizza: await item(pizzaCat.id, 'Margherita', 1_500),
    wine: await item(wineCat.id, 'Chianti', 1_200),
    pizzaCat: pizzaCat.id,
    wineCat: wineCat.id,
  };
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

type SoldOrder = { id: string; tradingDay: string; totalMinor: number; lines: { id: string }[] };

async function sell(lines: { menuItemId: string; quantity?: number }[], tipMinor = 0) {
  let order = await post(`/orders`, { locationId: loc, type: 'takeaway', covers: 2 }, staff);
  for (const l of lines)
    order = await post(`/orders/${order.id}/lines`, { course: 1, ...l }, staff);
  order = (
    await ok(await api('POST', `/orders/${order.id}/send`, staff, { version: order.version }))
  ).order;
  const paid = await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor, tipMinor },
    staff,
  );
  expect(paid.order.status).toBe('paid');
  return paid.order as SoldOrder;
}

const NY = 'America/New_York';
const LA = 'America/Los_Angeles';

const dashboard = async (extra = '', token = owner): Promise<Dashboard> =>
  ok(await api('GET', `/businesses/${biz}/dashboard?${extra}`, token));

/** As the schema owner with triggers off: history cannot be moved otherwise. */
const asOwner = (work: (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<unknown>) =>
  ownerDb.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await work(tx);
  });

/** Make a sale look paid on `day` (its trading day) at `minute` of the calendar day `on`, at a location. */
async function paidAt(
  order: SoldOrder,
  day: string,
  minute: number,
  {
    timezone = NY,
    on = day,
    location = loc,
  }: { timezone?: string; on?: string; location?: string } = {},
) {
  const at = zonedInstant(on, minute, timezone).toISOString();
  await asOwner(async (tx) => {
    await tx.execute(sql`update orders set trading_day = ${day}, opened_at = ${at}, closed_at = ${at},
      location_id = ${location} where id = ${order.id}`);
    await tx.execute(sql`update journal_entries set entry_date = ${day}, location_id = ${location}
      where source_type = 'order' and source_id = ${order.id}`);
    await tx.execute(sql`delete from daily_sales_rollups`);
  });
}

const place = (id = loc, timezone = NY) => ({ id, name: 'Venue', timezone, dayRolloverHour: 4 });
const salesAt = (
  now: Date,
  locations = [place()],
  silent: Map<string, Date | null> = new Map(),
  range: 'today' | 'week' | 'month' = 'today',
) =>
  withTenant(db, ORG_A.ids.org, (tx) =>
    dashboardSales(tx, { businessId: biz, locations, range, now, silent }),
  );

describe('the figures', () => {
  it("are the sales report's for the same days, refunds included", async () => {
    const a = await sell([{ menuItemId: m.pizza, quantity: 2 }, { menuItemId: m.wine }], 500);
    await sell([{ menuItemId: m.pizza }]);
    await post(`/orders/${a.id}/refunds`, {
      method: 'card',
      reason: 'Corked',
      lines: [{ lineId: a.lines[1]!.id, quantity: 1 }],
    });
    for (const range of ['today', 'week', 'month']) {
      const d = await dashboard(`range=${range}&locationId=${loc}`);
      const days = `from=${d.from}&to=${d.to}&locationId=${loc}`;
      const r = await ok(await api('GET', `/businesses/${biz}/sales-summary?${days}`, owner));
      expect(d.sales!.current).toEqual({
        netMinor: r.current.netMinor,
        orders: r.current.totals.orders,
        covers: r.current.totals.covers,
        averageOrderMinor: r.current.averageOrderMinor,
        byHour: r.current.byHour.map((h: { hour: number; netMinor: number }) => ({
          hour: h.hour,
          netMinor: h.netMinor,
        })),
      });
      expect(r.matchesLedger).toBe(true);
      const items = await ok(await api('GET', `/businesses/${biz}/sales-items?${days}`, owner));
      expect(d.sales!.topItems).toEqual(
        items.items
          .filter((i: { units: number }) => i.units > 0)
          .map((i: Record<string, unknown>) => ({
            name: i.name,
            categoryName: i.categoryName,
            units: i.units,
            netMinor: i.netMinor,
          })),
      );
    }
    const today = await dashboard();
    expect(today.sales!.current.netMinor).toBe(4_500);
    expect(today.sales!.trend).toHaveLength(14);
    expect(today.setup).toBeNull(); // it has sold: setup is over
    expect(today.day!.firstOrderAt).toMatch(/^\d\d:\d\d$/);
  });

  it('compares with the same weekday up to the same time, not the whole day', async () => {
    const lunch = await sell([{ menuItemId: m.pizza }]);
    const dinner = await sell([{ menuItemId: m.wine }]);
    const now = await sell([{ menuItemId: m.pizza, quantity: 2 }]);
    await paidAt(lunch, '2026-12-10', 14 * 60);
    await paidAt(dinner, '2026-12-10', 20 * 60);
    await paidAt(now, '2026-12-17', 13 * 60);
    const s = await salesAt(zonedInstant('2026-12-17', 14 * 60 + 6, NY));
    expect(s.current.netMinor).toBe(3_000);
    expect(s.previous).toMatchObject({
      from: '2026-12-10',
      to: '2026-12-10',
      partial: true,
      upTo: '14:06',
      netMinor: 1_500,
      orders: 1,
      byHour: [{ hour: 14, netMinor: 1_500 }],
      fullByHour: [
        { hour: 14, netMinor: 1_500 },
        { hour: 20, netMinor: 1_200 },
      ],
    });
    // Past midnight it is still Thursday's trading day: the whole evening before counts, by 01:30.
    const late = await salesAt(zonedInstant('2026-12-18', 90, NY));
    expect(late.current.netMinor).toBe(3_000);
    expect(late.previous).toMatchObject({ netMinor: 2_700, upTo: '01:30' });
    // A week: the days before are whole, only the last one is cut.
    const week = await salesAt(
      zonedInstant('2026-12-17', 14 * 60 + 6, NY),
      [place()],
      new Map(),
      'week',
    );
    expect(week.previous).toMatchObject({
      from: '2026-12-04',
      to: '2026-12-10',
      netMinor: 1_500,
      fullByHour: null,
    });
    const next = await salesAt(
      zonedInstant('2026-12-18', 9 * 60, NY),
      [place()],
      new Map(),
      'week',
    );
    expect(next.previous).toMatchObject({ to: '2026-12-11', netMinor: 2_700 });
  });

  it("uses each location's own clock, also when the clocks have changed in between", async () => {
    const west = await post('/locations', { businessId: biz, name: 'West', timezone: LA });
    const east = await sell([{ menuItemId: m.pizza }]);
    const westNoon = await sell([{ menuItemId: m.wine }]);
    // Both paid at 13:00 local. Now it is 14:00 in New York and 11:00 in Los Angeles.
    await paidAt(east, '2026-12-10', 13 * 60);
    await paidAt(westNoon, '2026-12-10', 13 * 60, { timezone: LA, location: west.id });
    const now = zonedInstant('2026-12-17', 14 * 60, NY);
    const both = await salesAt(now, [place(), place(west.id, LA)]);
    expect(both.previous).toMatchObject({ netMinor: 1_500, orders: 1, upTo: null, partial: true });

    // The US clocks went forward on 8 March 2026: 14:06 is compared with 14:06, not with 13:06.
    await paidAt(east, '2026-03-05', 14 * 60);
    await paidAt(westNoon, '2026-03-05', 14 * 60 + 30);
    const spring = await salesAt(zonedInstant('2026-03-12', 14 * 60 + 6, NY));
    expect(spring.previous).toMatchObject({ netMinor: 1_500, upTo: '14:06' });

    // Late on the 17th in New York it is still the 16th's trading day nowhere, but at 05:00 it is in Los Angeles.
    const early = zonedInstant('2026-12-17', 5 * 60, NY);
    expect(planOf(place(), 'today', early, early).today).toBe('2026-12-17');
    expect(planOf(place(west.id, LA), 'today', early, early).today).toBe('2026-12-16');
  });

  it('compares days gone by whole, and a month with the same weekdays', async () => {
    const at = zonedInstant('2026-12-24', 12 * 60, NY);
    const month = planOf(place(), 'month', at, at);
    expect([month.from, month.prevFrom, month.prevTo]).toEqual([
      '2026-12-01',
      '2026-11-03',
      '2026-11-26',
    ]);
    const past = await dashboard('range=custom&from=2026-01-05&to=2026-01-06');
    expect(past.sales!.previous).toMatchObject({
      from: '2025-12-29',
      to: '2025-12-30',
      partial: false,
      upTo: null,
      fullByHour: null,
    });
    expect((await api('GET', `/businesses/${biz}/dashboard?range=custom`, owner)).statusCode).toBe(
      400,
    );
  });
});

describe('the states', () => {
  it("stops the comparison at a silent Relay's last sync, and says when that was", async () => {
    const early = await sell([{ menuItemId: m.pizza }]);
    const later = await sell([{ menuItemId: m.wine }]);
    await paidAt(early, '2026-12-10', 11 * 60);
    await paidAt(later, '2026-12-10', 13 * 60);
    const synced = zonedInstant('2026-12-17', 12 * 60 + 7, NY);
    const s = await salesAt(
      zonedInstant('2026-12-17', 14 * 60 + 6, NY),
      [place()],
      new Map([[loc, synced]]),
    );
    expect(s.previous).toMatchObject({ netMinor: 1_500, upTo: '12:07' });

    const relay = newId();
    const lastSync = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await asOwner(async (tx) => {
      await tx.execute(sql`insert into devices (id, org_id, business_id, location_id, name, kind, token_hash, last_seen_at)
        values (${relay}, ${ORG_A.ids.org}, ${biz}, ${loc}, 'Relay', 'relay', ${relay}, ${lastSync})`);
      await tx.execute(sql`insert into relay_streams (device_id, org_id, location_id, last_batch_at)
        values (${relay}, ${ORG_A.ids.org}, ${loc}, ${lastSync})`);
    });
    expect((await dashboard()).offline).toMatchObject([{ locationId: loc, lastSyncAt: lastSync }]);
    await asOwner((tx) =>
      tx.execute(sql`update devices set last_seen_at = now() where id = ${relay}`),
    );
    expect((await dashboard()).offline).toEqual([]);
  });

  it('lists what is left to set up, until the first sale', async () => {
    const venue = await post('/locations', { businessId: biz, name: 'New Venue', timezone: NY });
    const at = `locationId=${venue.id}`;
    const left = async () => (await dashboard(at)).setup!.filter((s) => !s.done).map((s) => s.key);
    // The business has its tax and menu already; the venue has nothing yet, nor anyone with a PIN.
    expect(await left()).toEqual(['tables', 'staff', 'terminal', 'sale']);
    const d = await dashboard(at);
    expect(d.sales).toMatchObject({ everSold: false, topItems: [], current: { netMinor: 0 } });
    expect(d.setup!.find((s) => s.key === 'tables')!.optional).toBe(true);

    await post('/staff', {
      displayName: 'Nia New',
      roleKey: 'staff',
      pin: '2468',
      locationId: venue.id,
    });
    await post(`/locations/${venue.id}/tables`, { name: '1', area: 'Main', seats: 2 });
    await post('/devices/pairing-codes', { locationId: venue.id, name: 'Till', kind: 'terminal' });
    expect(await left()).toEqual(['terminal', 'sale']); // a code is not a paired tablet yet
    await asOwner((tx) =>
      tx.execute(sql`insert into devices (org_id, business_id, location_id, name, kind, token_hash)
        values (${ORG_A.ids.org}, ${biz}, ${venue.id}, 'Till', 'terminal', 'till-hash')`),
    );
    expect(await left()).toEqual(['sale']);

    const order = await sell([{ menuItemId: m.pizza }]);
    await paidAt(order, '2026-12-10', 600, { location: venue.id });
    expect((await dashboard(at)).setup).toBeNull();
  });

  it('knows a closed day from the opening hours, and when it opens next', async () => {
    const d0 = await dashboard();
    expect(d0.day).toMatchObject({ state: 'unknown', next: null });
    const storefront = newId();
    const today = d0.from;
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    await asOwner(async (tx) => {
      await tx.execute(sql`insert into storefronts (id, org_id, business_id, location_id, slug, display_name)
        values (${storefront}, ${ORG_A.ids.org}, ${biz}, ${loc}, 'dash-test', 'Venue')`);
      await tx.execute(sql`insert into storefront_hours (org_id, storefront_id, weekday, opens_minute, closes_minute)
        values (${ORG_A.ids.org}, ${storefront}, ${(weekday + 2) % 7}, 720, 1320)`);
    });
    const closed = (await dashboard()).day!;
    expect(closed).toMatchObject({ state: 'closed', next: { minute: 720 } });
    expect(new Date(`${closed.next!.day}T00:00:00Z`).getUTCDay()).toBe((weekday + 2) % 7);
    await asOwner((tx) =>
      tx.execute(sql`insert into storefront_hours (org_id, storefront_id, weekday, opens_minute, closes_minute)
        values (${ORG_A.ids.org}, ${storefront}, ${weekday}, 600, 1320)`),
    );
    expect((await dashboard()).day!.state).toBe('open');
    await asOwner((tx) =>
      tx.execute(sql`insert into storefront_hours (org_id, storefront_id, closed_on)
        values (${ORG_A.ids.org}, ${storefront}, ${today})`),
    );
    expect((await dashboard()).day!.state).toBe('closed');
  });

  it('counts open tables and what is below par, the emptiest first', async () => {
    const t1 = await post(`/locations/${loc}/tables`, { name: 'T1', area: 'Main', seats: 2 });
    await post(`/locations/${loc}/tables`, { name: 'T2', area: 'Main', seats: 2 });
    await post('/orders', { locationId: loc, type: 'dine_in', tableId: t1.id, covers: 2 }, staff);
    const stock = async (name: string, qty: number, par: number) => {
      const id = newId();
      await asOwner(async (tx) => {
        await tx.execute(sql`insert into stock_items (id, org_id, business_id, name, category, base_unit, par_milli)
          values (${id}, ${ORG_A.ids.org}, ${biz}, ${name}, 'food', 'g', ${par})`);
        await tx.execute(sql`insert into stock_levels (org_id, business_id, location_id, stock_item_id, qty_milli)
          values (${ORG_A.ids.org}, ${biz}, ${loc}, ${id}, ${qty})`);
      });
    };
    await stock('Guanciale', 900_000, 3_000_000);
    await stock('Mozzarella', 100_000, 8_000_000);
    await stock('Flour', 9_000_000, 8_000_000);
    const d = await dashboard();
    expect(d.tables).toEqual({ open: 1, total: 2 });
    expect(d.lowStock!.count).toBe(2);
    expect(d.lowStock!.items.map((i) => i.name)).toEqual(['Mozzarella', 'Guanciale']);
    expect(d.lowStock!.items[0]!.canOrder).toBe(false); // nothing to buy it in
  });

  it('counts an item with none left that never had a delivery, once stock is counted', async () => {
    const id = newId();
    const count = newId();
    await asOwner(async (tx) => {
      await tx.execute(sql`insert into stock_items (id, org_id, business_id, name, category, base_unit, par_milli)
        values (${id}, ${ORG_A.ids.org}, ${biz}, 'Saffron', 'food', 'g', 5000)`);
    });
    expect((await dashboard()).lowStock!.count).toBe(0); // nothing is counted yet: Tably cannot know
    await asOwner(async (tx) => {
      await tx.execute(sql`insert into stock_counts (id, org_id, business_id, location_id, kind, status, posted_at, entry_date)
        values (${count}, ${ORG_A.ids.org}, ${biz}, ${loc}, 'first', 'posted', now(), current_date)`);
    });
    const d = await dashboard();
    expect(d.lowStock).toMatchObject({
      count: 1,
      items: [{ name: 'Saffron', qtyMilli: 0, parMilli: 5_000 }],
    });
  });

  it('shows each person their own part only', async () => {
    await sell([{ menuItemId: m.pizza }]);
    const other = await post('/locations', { businessId: biz, name: 'Other', timezone: NY });
    const person = async (roleKey: string, locationId?: string) => {
      const email = `${roleKey}-${locationId ? 'one' : 'all'}@alpha.test`;
      await post('/staff', {
        displayName: roleKey,
        roleKey,
        email,
        password: 'member-password-1',
        locationId,
      });
      return loginAs(ctx.app, email, 'member-password-1');
    };
    const waiter = await dashboard('', await person('staff'));
    expect(waiter).toMatchObject({ sales: null, lowStock: null, setup: null });
    expect(waiter.tables).not.toBeNull();
    const local = await person('manager', loc);
    expect((await dashboard('', local)).locations.map((l) => l.id)).toEqual([loc]);
    const url = `/businesses/${biz}/dashboard?locationId=${other.id}`;
    expect((await api('GET', url, local)).statusCode).toBe(403);
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/businesses/${biz}/dashboard`, stranger)).statusCode).toBe(404);
  });
});
