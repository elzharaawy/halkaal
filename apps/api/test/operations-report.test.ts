import { computeTax } from '@tably/domain';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db';
import {
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let ownerDb: Db;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const o = createDb(process.env.DATABASE_OWNER_URL!);
  ownerDb = o.db;
  closeDb = () => o.pool.end();
});
afterAll(async () => {
  await ctx.app.close();
  await closeDb();
});

const api = (method: 'GET' | 'POST', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const RATE = 88_750;
const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const post = async (path: string, body: unknown, token = owner) =>
  ok(await api('POST', path, token, body), 201);

let m: { pizza: string; wine: string; table: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: RATE });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'Food' });
  const oven = await post(`/businesses/${biz}/stations`, { name: 'Pizza oven' });
  const item = async (name: string, basePriceMinor: number, stationId?: string) =>
    (
      await post(`/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        modifierGroupIds: [],
        ...(stationId ? { stationId } : {}),
      })
    ).id as string;
  m = {
    pizza: await item('Margherita', 1_500, oven.id),
    wine: await item('Chianti', 1_200),
    table: (await post(`/locations/${loc}/tables`, { name: '12', seats: 4 })).id,
  };
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

type Sent = {
  id: string;
  version: number;
  totalMinor: number;
  tradingDay: string;
  lines: { id: string }[];
};

async function sendOrder(
  lines: { menuItemId: string; quantity?: number }[],
  tableId: string | null,
  covers: number,
): Promise<Sent> {
  let order = await post(
    `/orders`,
    { locationId: loc, type: tableId ? 'dine_in' : 'takeaway', tableId, covers },
    staff,
  );
  for (const l of lines)
    order = await post(`/orders/${order.id}/lines`, { course: 1, ...l }, staff);
  return (
    await ok(await api('POST', `/orders/${order.id}/send`, staff, { version: order.version }))
  ).order;
}

async function pay(order: Sent) {
  const paid = await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor },
    staff,
  );
  expect(paid.order.status).toBe('paid');
  return paid.order as Sent;
}

const report = async (path: string, day: string, token = owner) =>
  api('GET', `/businesses/${biz}/${path}?from=${day}&to=${day}`, token);

describe('operations reports (phase 5 slice 3)', () => {
  it('times kitchen tickets from sent to bumped, per station, with the late share', async () => {
    const a = await sendOrder([{ menuItemId: m.pizza }, { menuItemId: m.wine }], m.table, 2);
    const b = await sendOrder([{ menuItemId: m.pizza }], null, 1);
    // Bump times written directly: 8 and 16 minutes at the oven, 2 minutes for the item with no station.
    await ownerDb.execute(sql`
      update kitchen_tickets set done_at = sent_at + case
        when order_id = ${a.id} and station_id is not null then interval '8 minutes'
        when order_id = ${a.id} then interval '2 minutes'
        else interval '16 minutes' end,
        status = 'done'
      where order_id in (${a.id}, ${b.id})`);
    // A ticket still on the screen is not counted.
    await sendOrder([{ menuItemId: m.pizza }], null, 1);

    const k = await ok(await report('kitchen-times', a.tradingDay));
    expect(k.all).toEqual({
      tickets: 3,
      averageSeconds: Math.round((8 * 60 + 16 * 60 + 2 * 60) / 3),
      p90Seconds: 16 * 60,
      late: 1,
    });
    expect(k.lateMinutes).toBe(15);
    expect(k.latePeak).not.toBeNull();
    expect(k.previousAverageSeconds).toBeNull();
    expect(k.stations.map((s: { name: string; tickets: number }) => [s.name, s.tickets])).toEqual([
      ['Pizza oven', 2],
      ['No station', 1],
    ]);
    expect(k.stations[0]).toMatchObject({ averageSeconds: 12 * 60, late: 1, slowest: null });
  });

  it('counts covers, time at the table and turns per table', async () => {
    const a = await pay(await sendOrder([{ menuItemId: m.pizza }], m.table, 3));
    await pay(await sendOrder([{ menuItemId: m.wine }], null, 1));
    await sendOrder([{ menuItemId: m.wine }], null, 5); // still open: not counted
    const c = await ok(await report('covers', a.tradingDay));
    expect(c).toMatchObject({
      orders: 2,
      covers: 4,
      tableOrders: 1,
      coversPerOrder: 2,
      tables: 1,
      turnsPerTableDay: 1,
    });
    expect(c.averageTableSeconds).toBeGreaterThanOrEqual(0);
    expect(c.byDay).toEqual([
      {
        day: a.tradingDay,
        orders: 2,
        covers: 4,
        tableOrders: 1,
        averageTableSeconds: c.averageTableSeconds,
      },
    ]);
  });

  it('lists voids and refunds with reasons, who did them and who approved', async () => {
    const order = await sendOrder(
      [{ menuItemId: m.pizza, quantity: 2 }, { menuItemId: m.wine }],
      m.table,
      2,
    );
    const voided = await ok(
      await api('POST', `/orders/${order.id}/lines/${order.lines[1]!.id}/void`, staff, {
        reason: 'Rang twice',
        approval,
      }),
    );
    const paid = await pay(voided.order ?? voided);
    await post(`/orders/${paid.id}/refunds`, {
      method: 'card',
      reason: 'Guest complaint: cold',
      lines: [{ lineId: order.lines[0]!.id, quantity: 1 }],
    });
    const second = await pay(await sendOrder([{ menuItemId: m.wine }], null, 1));
    await post(`/orders/${second.id}/refunds`, { method: 'card', reason: 'Charged twice' });

    const r = await ok(await report('voids-refunds', order.tradingDay));
    const wine = computeTax(1_200, RATE).grossMinor;
    const pizza = computeTax(1_500, RATE).grossMinor;
    expect(r.voids).toEqual({ count: 1, amountMinor: wine });
    expect(r.refunds).toEqual({ count: 2, amountMinor: pizza + wine });
    expect(r.approved).toBe(1); // the void; the owner's refunds needed nobody
    expect(r.rows).toHaveLength(3);
    const byWhat = Object.fromEntries(r.rows.map((x: { what: string }) => [x.what, x]));
    expect(byWhat['Chianti × 1']).toMatchObject({
      kind: 'void',
      reason: 'Rang twice',
      byName: ORG_A.staffName,
      approvedByName: ORG_A.manager!.name,
    });
    expect(byWhat['Margherita × 1']).toMatchObject({
      kind: 'refund',
      amountMinor: pizza,
      reason: 'Guest complaint: cold',
      byName: ORG_A.ownerName,
      approvedByName: null,
    });
    expect(byWhat['Whole bill']).toMatchObject({ kind: 'refund', reason: 'Charged twice' });
    // newest first
    expect(r.rows[0].at >= r.rows[2].at).toBe(true);

    expect((await report('voids-refunds', order.tradingDay, staff)).statusCode).toBe(403);
  });
});
