import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
const manager = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const post = async (path: string, body: unknown, token = owner) =>
  ok(await api('POST', path, token, body), 201);
const refused = async (res: Awaited<ReturnType<typeof api>>, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error.code).toBe(code);
};

let m: { burger: string; cola: string; cheese: string; beef: string; bun: string; cheddar: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 0 });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'All' });
  const extras = await post(`/businesses/${biz}/modifier-groups`, {
    name: 'Extras',
    minSelect: 0,
    maxSelect: 1,
    options: [{ name: 'Extra cheese', priceDeltaMinor: 150 }],
  });
  const item = async (name: string, basePriceMinor: number, modifierGroupIds: string[] = []) =>
    (
      await post(`/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        modifierGroupIds,
      })
    ).id as string;
  const stock = async (name: string, baseUnit: string) =>
    (await post(`/businesses/${biz}/stock-items`, { name, category: 'food', baseUnit }))
      .id as string;
  m = {
    burger: await item('Burger', 1_200, [extras.id]),
    cola: await item('Cola', 300),
    cheese: extras.options[0].id,
    beef: await stock('Beef', 'g'),
    bun: await stock('Bun', 'each'),
    cheddar: await stock('Cheddar', 'g'),
  };
  await post(`/businesses/${biz}/recipes`, {
    target: { kind: 'menu_item', id: m.burger },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [
      { stockItemId: m.beef, qtyMilli: 150_000 },
      { stockItemId: m.bun, qtyMilli: 1_000 },
    ],
  });
  await post(`/businesses/${biz}/recipes`, {
    target: { kind: 'modifier_option', id: m.cheese },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [{ stockItemId: m.cheddar, qtyMilli: 30_000 }],
  });
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** Opening stock: beef at $1.00 / 100 g (10 kg = $100 by default), 50 buns for $25, 1 kg cheddar for $12. */
async function firstCount(beefMilli = 10_000_000) {
  const count = await post(`/locations/${loc}/stock-counts`, { kind: 'first' });
  await ok(
    await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
      lines: [
        { stockItemId: m.beef, countedMilli: beefMilli, valueMinor: beefMilli / 1_000 },
        { stockItemId: m.bun, countedMilli: 50_000, valueMinor: 2_500 },
        { stockItemId: m.cheddar, countedMilli: 1_000_000, valueMinor: 1_200 },
      ],
    }),
  );
  await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));
}

async function sell(
  lines: { menuItemId: string; quantity?: number; modifierOptionIds?: string[] }[],
) {
  let order = await post(`/orders`, { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  for (const l of lines)
    order = await post(`/orders/${order.id}/lines`, { course: 1, ...l }, staff);
  order = (
    await ok(await api('POST', `/orders/${order.id}/send`, staff, { version: order.version }))
  ).order;
  const paid = await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor },
    staff,
  );
  expect(paid.order.status).toBe('paid');
  return paid.order as { id: string; tradingDay: string; lines: { id: string }[] };
}

const levels = async () =>
  Object.fromEntries(
    (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels.map(
      (l: { stockItemId: string; qtyMilli: number; valueMinor: number }) => [
        l.stockItemId,
        [l.qtyMilli, l.valueMinor],
      ],
    ),
  );
/** Debit minus credit per account code of the entries of one source. */
const entryOf = async (sourceType: string, sourceId: string) =>
  Object.fromEntries(
    (
      await withTenant(db, ORG_A.ids.org, (tx) =>
        tx.execute<{ code: string; net: string }>(sql`
          select a.code, sum(jl.debit_minor - jl.credit_minor) as net
          from journal_entries je
          join journal_lines jl on jl.entry_id = je.id
          join accounts a on a.id = jl.account_id
          where je.source_type = ${sourceType} and je.source_id = ${sourceId}
          group by a.code`),
      )
    ).rows.map((r) => [r.code, Number(r.net)]),
  );
const reconcile = () => withTenant(db, ORG_A.ids.org, (tx) => reconcileStock(tx, biz));

describe('regular counts (phase 4 slice 7)', () => {
  it('is blind until submitted, books the differences against what was expected then', async () => {
    await refused(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'regular' }),
      409,
      'INVENTORY_NOT_LIVE',
    );
    await firstCount();
    await sell([{ menuItemId: m.burger, quantity: 2 }]); // beef 9.7 kg, 48 buns

    const count = await post(`/locations/${loc}/stock-counts`, { kind: 'regular' });
    expect(count).toMatchObject({ kind: 'regular', status: 'open', review: null });
    expect(count.itemIds).toHaveLength(3);
    // starting again answers the same count
    expect(
      (await ok(await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'regular' })))
        .id,
    ).toBe(count.id);
    let c = await ok(
      await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
        lines: [
          { stockItemId: m.beef, countedMilli: 9_500_000, valueMinor: 99_999 },
          { stockItemId: m.bun, countedMilli: 48_000 },
        ],
      }),
    );
    // blind: nothing about what is expected
    expect(c.lines[0]).toMatchObject({
      expectedMilli: null,
      differenceMilli: null,
      valueMinor: null,
    });
    expect(c.review).toBeNull();

    await refused(
      await api('POST', `/stock-counts/${count.id}/submit`, owner, {}),
      409,
      'UNCOUNTED_ITEMS',
    );
    c = await ok(
      await api('POST', `/stock-counts/${count.id}/submit`, owner, { blankAsZero: true }),
    );
    expect(c.status).toBe('counted');
    const line = (id: string) => c.lines.find((l: { stockItemId: string }) => l.stockItemId === id);
    expect(line(m.beef)).toMatchObject({
      expectedMilli: 9_700_000,
      differenceMilli: -200_000,
      differenceValueMinor: -200,
    });
    expect(line(m.cheddar)).toMatchObject({ countedMilli: 0, differenceValueMinor: -1_200 });
    expect(c.review).toMatchObject({
      matched: 1,
      different: 2,
      lossMinor: 1_400,
      gainMinor: 0,
      netMinor: -1_400,
      needsApproval: false,
    });
    await refused(
      await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
        lines: [{ stockItemId: m.beef, countedMilli: 1 }],
      }),
      409,
      'COUNT_SUBMITTED',
    );

    // a sale between submitting and posting stays: the count moves stock by its difference
    await sell([{ menuItemId: m.burger }]);
    const posted = await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));
    expect(posted).toMatchObject({ status: 'posted', totalValueMinor: -1_400 });
    expect(await levels()).toEqual({
      [m.beef]: [9_350_000, 9_350],
      [m.bun]: [47_000, 2_350],
      [m.cheddar]: [0, 0],
    });
    expect(await entryOf('stock_count', count.id)).toEqual({ '1200': -1_400, '5100': 1_400 });
    expect(await reconcile()).toEqual([]);
    // the next count can start
    expect((await post(`/locations/${loc}/stock-counts`, { kind: 'regular' })).id).not.toBe(
      count.id,
    );
  });

  it('values a gain at the average cost, and counts one area or category only', async () => {
    await firstCount();
    await ok(await api('PATCH', `/stock-items/${m.cheddar}`, owner, { area: 'Fridge' }));
    const count = await post(`/locations/${loc}/stock-counts`, { kind: 'regular', area: 'Fridge' });
    expect(count).toMatchObject({ scopeArea: 'Fridge', itemIds: [m.cheddar] });
    await ok(
      await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
        lines: [{ stockItemId: m.cheddar, countedMilli: 1_250_000 }],
      }),
    );
    const c = await ok(await api('POST', `/stock-counts/${count.id}/submit`, owner, {}));
    expect(c.review).toMatchObject({ gainMinor: 300, netMinor: 300 });
    await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));
    expect((await levels())[m.cheddar]).toEqual([1_250_000, 1_500]);
    expect(await entryOf('stock_count', count.id)).toEqual({ '1200': 300, '5100': -300 });
    expect(await reconcile()).toEqual([]);
  });

  it('needs a manager over the tolerance, and for a recount', async () => {
    await firstCount(20_000_000); // 20 kg of beef worth $200
    // an HQ user at the location who may count but not manage inventory
    await ownerDb.execute(
      sql`update roles set permissions = permissions || array['inventory:count', 'inventory:view']
          where id = ${ORG_A.ids.roles.staff}`,
    );
    await post('/staff', {
      displayName: 'Cara Counter',
      roleKey: 'staff',
      locationId: loc,
      email: 'counter@alpha.test',
      password: 'counting-is-fun-1',
    });
    const counter = await loginAs(ctx.app, 'counter@alpha.test', 'counting-is-fun-1');
    const count = await post(`/locations/${loc}/stock-counts`, { kind: 'regular' }, counter);
    await ok(
      await api('PUT', `/stock-counts/${count.id}/lines`, counter, {
        lines: [
          { stockItemId: m.beef, countedMilli: 0 },
          { stockItemId: m.bun, countedMilli: 50_000 },
          { stockItemId: m.cheddar, countedMilli: 1_000_000 },
        ],
      }),
    );
    const c = await ok(await api('POST', `/stock-counts/${count.id}/submit`, counter, {}));
    expect(c.review).toMatchObject({
      netMinor: -20_000,
      toleranceMinor: 15_000,
      needsApproval: true,
    });

    const approvers = await ok(await api('GET', `/stock-counts/${count.id}/approvers`, counter));
    expect(approvers.approvers).toEqual([
      expect.objectContaining({ membershipId: ORG_A.manager!.membershipId }),
    ]);
    await refused(
      await api('POST', `/stock-counts/${count.id}/post`, counter, {}),
      403,
      'APPROVAL_REQUIRED',
    );
    await refused(
      await api('POST', `/stock-counts/${count.id}/post`, counter, {
        approval: { ...manager, pin: '0000' },
      }),
      403,
      'INVALID_PIN',
    );
    // nothing was booked by the refused posts
    expect((await levels())[m.beef]).toEqual([20_000_000, 20_000]);

    // a recount of the beef: a manager decides it, then the count is blind again
    await refused(
      await api('POST', `/stock-counts/${count.id}/recount`, counter, { stockItemIds: [m.beef] }),
      403,
      'APPROVAL_REQUIRED',
    );
    const again = await ok(
      await api('POST', `/stock-counts/${count.id}/recount`, counter, {
        stockItemIds: [m.beef],
        approval: manager,
      }),
    );
    expect(again).toMatchObject({ status: 'open', review: null });
    expect(again.lines).toHaveLength(2);
    expect(again.lines.every((l: { expectedMilli: null }) => l.expectedMilli === null)).toBe(true);
    await ok(
      await api('PUT', `/stock-counts/${count.id}/lines`, counter, {
        lines: [{ stockItemId: m.beef, countedMilli: 2_000_000 }],
      }),
    );
    await ok(await api('POST', `/stock-counts/${count.id}/submit`, counter, {}));
    const posted = await ok(
      await api('POST', `/stock-counts/${count.id}/post`, counter, { approval: manager }),
    );
    expect(posted).toMatchObject({ status: 'posted', approvedByName: ORG_A.manager!.name });
    expect((await levels())[m.beef]).toEqual([2_000_000, 2_000]);
    expect(await reconcile()).toEqual([]);
  });
});

describe('returns to stock after a refund (phase 4 slice 7)', () => {
  it('puts back part of what a refunded sale took, at the value it left with', async () => {
    await firstCount();
    const order = await sell([
      { menuItemId: m.burger, quantity: 2, modifierOptionIds: [m.cheese] },
    ]);
    const back = (body: object) => api('POST', `/orders/${order.id}/stock-returns`, owner, body);
    await refused(await back({ stockItemId: m.beef, qtyMilli: 100_000 }), 409, 'NOT_REFUNDED');

    await post(
      `/orders/${order.id}/refunds`,
      { method: 'card', reason: 'Sent back cold', approval: manager },
      staff,
    );
    const list = await ok(await api('GET', `/locations/${loc}/refunded-sales`, owner));
    expect(list.sales).toHaveLength(1);
    expect(list.sales[0].items).toEqual([
      expect.objectContaining({ name: 'Beef', takenMilli: 300_000, returnedMilli: 0 }),
      expect.objectContaining({ name: 'Bun', takenMilli: 2_000 }),
      expect.objectContaining({ name: 'Cheddar', takenMilli: 60_000 }),
    ]);

    const one = await ok(
      await back({ stockItemId: m.beef, qtyMilli: 100_000, note: 'Untouched' }),
      201,
    );
    expect(one).toMatchObject({ qtyMilli: 100_000, valueMinor: 100 });
    await refused(await back({ stockItemId: m.beef, qtyMilli: 200_001 }), 409, 'MORE_THAN_TAKEN');
    await ok(await back({ stockItemId: m.beef, qtyMilli: 200_000 }), 201);
    await refused(await back({ stockItemId: m.beef, qtyMilli: 1 }), 409, 'MORE_THAN_TAKEN');
    expect((await levels())[m.beef]).toEqual([10_000_000, 10_000]);
    expect(await entryOf('stock_return', one.id)).toEqual({ '1200': 100, '5000': -100 });
    const after = await ok(await api('GET', `/locations/${loc}/refunded-sales`, owner));
    expect(after.sales[0].items[0]).toMatchObject({ returnedMilli: 300_000 });
    expect(await reconcile()).toEqual([]);
  });
});

describe('re-running deductions (phase 4 slice 7)', () => {
  it("deducts past sales again with today's recipes, as corrections", async () => {
    await firstCount();
    const order = await sell([{ menuItemId: m.burger }, { menuItemId: m.cola, quantity: 2 }]);
    const att = await ok(await api('GET', `/locations/${loc}/stock-attention`, owner));
    expect(att.noRecipe).toEqual([expect.objectContaining({ menuItemId: m.cola, quantity: 2 })]);

    // the fixes: a recipe for the cola, and the burger really takes 200 g of beef
    const can = (
      await post(`/businesses/${biz}/stock-items`, {
        name: 'Cola can',
        category: 'beverage',
        baseUnit: 'each',
      })
    ).id;
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: m.cola },
      yieldMilli: 1_000,
      lines: [{ stockItemId: can, qtyMilli: 1_000 }],
    });
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: m.burger },
      yieldMilli: 1_000,
      lines: [
        { stockItemId: m.beef, qtyMilli: 200_000 },
        { stockItemId: m.bun, qtyMilli: 1_000 },
      ],
    });
    await refused(
      await api('POST', `/locations/${loc}/deduction-runs`, owner, {
        from: '2026-01-01',
        to: '2026-03-01',
      }),
      400,
      'RANGE_TOO_LONG',
    );
    const day = order.tradingDay;
    const run = await post(`/locations/${loc}/deduction-runs`, { from: day, to: day });
    // 50 g more beef ($0.50); two cans from none on hand (no cost)
    expect(run).toMatchObject({ orders: 1, changed: 1, valueMinor: 50 });
    expect(await levels()).toMatchObject({ [m.beef]: [9_800_000, 9_800], [can]: [-2_000, 0] });
    expect(await entryOf('stock_rerun', run.id)).toEqual({ '1200': -50, '5000': 50 });

    // nothing changes the second time
    const twice = await post(`/locations/${loc}/deduction-runs`, { from: day, to: day });
    expect(twice).toMatchObject({ orders: 1, changed: 0, valueMinor: 0 });
    expect(await entryOf('stock_rerun', twice.id)).toEqual({});

    // a smaller recipe gives back at the value it was taken at
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: m.burger },
      yieldMilli: 1_000,
      lines: [{ stockItemId: m.bun, qtyMilli: 1_000 }],
    });
    const less = await post(`/locations/${loc}/deduction-runs`, { from: day, to: day });
    expect(less).toMatchObject({ changed: 1, valueMinor: -200 });
    expect((await levels())[m.beef]).toEqual([10_000_000, 10_000]);

    // the sales sold without a recipe are dealt with now
    const later = await ok(await api('GET', `/locations/${loc}/stock-attention`, owner));
    expect(later.noRecipe).toEqual([]);
    const runs = await ok(await api('GET', `/locations/${loc}/deduction-runs`, owner));
    expect(runs.runs).toHaveLength(3);
    expect(await reconcile()).toEqual([]);
  });

  it('needs inventory:manage', async () => {
    await firstCount();
    await refused(
      await api('POST', `/locations/${loc}/deduction-runs`, staff, {
        from: '2026-01-01',
        to: '2026-01-01',
      }),
      403,
      'FORBIDDEN',
    );
  });
});
