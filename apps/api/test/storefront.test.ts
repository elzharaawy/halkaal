import { schema } from '@tably/db/pg';
import { computeTax, PUBLIC_MENU_ITEM_KEYS } from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { seedDemoMenu } from '../src/seed/seed-menu';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

// Phase 7 slice 3: storefront settings (HQ) and the public storefront API. The public side resolves the tenant from
// the address through one SECURITY DEFINER function and answers allow-listed projections only: these tests check that
// nothing of another business, and no staff, cost or internal data, can come out of it.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let ownerA: string;
let ownerB: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const runtime = createDb(process.env.DATABASE_URL!);

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await runtime.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  ownerA = await loginAs(ctx.app, ORG_A.ownerEmail);
  ownerB = await loginAs(ctx.app, ORG_B.ownerEmail);
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
const api = (method: Method, url: string, token: string | null, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: token ? bearer(token) : {},
    payload: payload as never,
  });
const pub = (path: string) => api('GET', `/public/storefronts/${path}`, null);

const HOURS = {
  weekly: [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
    weekday,
    opensMinute: 11 * 60 + 30,
    closesMinute: 22 * 60,
  })),
  closedDays: ['2099-12-25'],
};

/** Sets up and publishes a storefront for an organisation's seeded location. */
async function publish(token: string, locationId: string, slug: string, name: string) {
  const put = await api('PUT', `/locations/${locationId}/storefront`, token, {
    slug,
    displayName: name,
    description: 'Fresh pasta, made every morning',
    contactPhone: '(212) 555-0100',
  });
  expect(put.statusCode, put.body).toBe(200);
  expect(
    (await api('PUT', `/locations/${locationId}/storefront/hours`, token, HOURS)).statusCode,
  ).toBe(200);
  const res = await api('POST', `/locations/${locationId}/storefront/publish`, token, {
    published: true,
  });
  expect(res.statusCode, res.body).toBe(200);
  // Pickup is off until somebody turns it on.
  const on = await api('PUT', `/locations/${locationId}/storefront/switches`, token, {
    pickupOrders: true,
  });
  expect(on.statusCode, on.body).toBe(200);
  return on.json();
}

/** A menu item only Bravo sells, with a modifier, so isolation has something distinctive to look for. */
async function bravoMenu() {
  const biz = ORG_B.ids.business;
  const cat = await api('POST', `/businesses/${biz}/menu-categories`, ownerB, {
    name: 'Bravo Burgers',
  });
  expect(cat.statusCode, cat.body).toBe(201);
  const tax = await api('POST', `/businesses/${biz}/tax-categories`, ownerB, {
    name: 'Bravo tax',
    ratePpm: 88_750,
  });
  expect(tax.statusCode, tax.body).toBe(201);
  const item = await api('POST', `/businesses/${biz}/menu-items`, ownerB, {
    categoryId: cat.json().id,
    taxCategoryId: tax.json().id,
    name: 'Bravo Secret Burger',
    description: 'Only at Bravo',
    basePriceMinor: 1_850,
  });
  expect(item.statusCode, item.body).toBe(201);
  return item.json().id as string;
}

const FORBIDDEN_KEYS = [
  'orgId',
  'businessId',
  'locationId',
  'storefrontId',
  'taxCategoryId',
  'taxRatePpm',
  'stationId',
  'revenueAccountId',
  'revenueAccountCode',
  'cost',
  'costMinor',
  'recipe',
  'isActive',
  'online',
  'published',
  'slotCapacity',
  'email',
  'pinHash',
  'createdAt',
  'updatedAt',
];

/** Every key anywhere in a JSON value. */
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysOf(v, out);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysOf(v, out);
    }
  return out;
}

/** Nothing internal to an organisation: its ids, people, e-mails, account codes. */
function internalStrings(o: typeof ORG_A) {
  return [
    o.ids.org,
    o.ids.business,
    o.ids.location,
    o.ids.ownerUser,
    o.ids.staffMembership,
    o.ownerEmail,
    o.ownerName,
    o.staffName,
    o.manager!.name,
    o.orgName,
    o.deviceToken,
  ];
}

describe('storefront settings (HQ)', () => {
  it('sets up, publishes and unpublishes a storefront; the address is unique across Tably', async () => {
    const loc = ORG_A.ids.location;
    const empty = (await api('GET', `/locations/${loc}/storefront`, ownerA)).json();
    expect(empty).toMatchObject({
      storefront: null,
      entitled: true,
      hours: { weekly: [], closedDays: [] },
    });

    const put = await api('PUT', `/locations/${loc}/storefront`, ownerA, {
      slug: 'Alpha-Camden',
      displayName: 'Alpha Bistro',
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json().storefront).toMatchObject({
      slug: 'alpha-camden',
      published: false,
      pickupLeadMinutes: 20,
      slotCapacity: 10,
      tipsEnabled: false,
    });
    // No hours yet: publishing is refused.
    const early = await api('POST', `/locations/${loc}/storefront/publish`, ownerA, {
      published: true,
    });
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('NO_HOURS');

    const overlap = await api('PUT', `/locations/${loc}/storefront/hours`, ownerA, {
      weekly: [
        { weekday: 1, opensMinute: 600, closesMinute: 900 },
        { weekday: 1, opensMinute: 840, closesMinute: 1200 },
      ],
      closedDays: [],
    });
    expect(overlap.json().error.code).toBe('HOURS_OVERLAP');

    // Lunch and dinner on Monday, Friday until 02:00 on Saturday morning: kept as typed.
    const split = await api('PUT', `/locations/${loc}/storefront/hours`, ownerA, {
      weekly: [
        { weekday: 1, opensMinute: 1020, closesMinute: 1320 },
        { weekday: 1, opensMinute: 690, closesMinute: 900 },
        { weekday: 5, opensMinute: 1080, closesMinute: 1560 },
        { weekday: 6, opensMinute: 120, closesMinute: 600 },
      ],
      closedDays: [],
    });
    expect(split.statusCode).toBe(200);
    expect(split.json().hours.weekly).toEqual([
      { weekday: 1, opensMinute: 690, closesMinute: 900 },
      { weekday: 1, opensMinute: 1020, closesMinute: 1320 },
      { weekday: 5, opensMinute: 1080, closesMinute: 1560 },
      { weekday: 6, opensMinute: 120, closesMinute: 600 },
    ]);
    // Friday night running into Saturday's opening, and Saturday night into Sunday's.
    for (const weekly of [
      [
        { weekday: 5, opensMinute: 1080, closesMinute: 1560 },
        { weekday: 6, opensMinute: 60, closesMinute: 600 },
      ],
      [
        { weekday: 6, opensMinute: 1200, closesMinute: 1620 },
        { weekday: 0, opensMinute: 120, closesMinute: 600 },
      ],
    ]) {
      const late = await api('PUT', `/locations/${loc}/storefront/hours`, ownerA, {
        weekly,
        closedDays: [],
      });
      expect(late.statusCode).toBe(409);
      expect(late.json().error.code).toBe('HOURS_OVERLAP');
    }
    expect(
      (
        await api('PUT', `/locations/${loc}/storefront/hours`, ownerA, {
          weekly: [{ weekday: 2, opensMinute: 600, closesMinute: 2100 }],
          closedDays: [],
        })
      ).statusCode,
    ).toBe(400);

    const published = await publish(ownerA, loc, 'alpha-camden', 'Alpha Bistro');
    expect(published.storefront.published).toBe(true);
    expect(published.hours.weekly).toHaveLength(7);
    expect(published.hours.closedDays).toEqual(['2099-12-25']);

    // Another business cannot take the address, nor a reserved word or a malformed one.
    const taken = await api('PUT', `/locations/${ORG_B.ids.location}/storefront`, ownerB, {
      slug: 'alpha-camden',
      displayName: 'Bravo Bar',
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('SLUG_TAKEN');
    expect(taken.body).not.toContain(ORG_A.ids.org);
    for (const slug of ['admin', 'a', 'bad--slug', '-x-', 'ÜBER', 'a'.repeat(41)])
      expect(
        (
          await api('PUT', `/locations/${ORG_B.ids.location}/storefront`, ownerB, {
            slug,
            displayName: 'Bravo Bar',
          })
        ).statusCode,
        slug,
      ).toBe(400);

    const off = await api('POST', `/locations/${loc}/storefront/publish`, ownerA, {
      published: false,
    });
    expect(off.json().storefront.published).toBe(false);
    expect((await pub('alpha-camden')).statusCode).toBe(404);
  });

  it('needs storefront:manage for the whole business; other organisations see no such location', async () => {
    const loc = ORG_A.ids.location;
    const res = await api('POST', '/staff', ownerA, {
      displayName: 'Lou Location',
      roleKey: 'manager',
      locationId: loc,
      email: 'mgr@alpha.test',
      password: 'manager-password-1',
      pin: '1593',
    });
    expect(res.statusCode, res.body).toBe(201);
    const mgr = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
    expect((await api('GET', `/locations/${loc}/storefront`, mgr)).statusCode).toBe(403);
    expect(
      (await api('PUT', `/locations/${loc}/storefront`, mgr, { slug: 'mine', displayName: 'Mine' }))
        .statusCode,
    ).toBe(403);

    const staff = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: '2468' },
    });
    expect(staff.statusCode, staff.body).toBe(200);
    expect(
      (await api('GET', `/locations/${loc}/storefront`, staff.json().accessToken)).statusCode,
    ).toBe(403);

    const other = await api('GET', `/locations/${loc}/storefront`, ownerB);
    expect([403, 404]).toContain(other.statusCode);
    expect(other.body).not.toContain(ORG_A.locationName);
  });

  it('without the plan: no set-up and no publishing, but what was set up is shown and can be unpublished', async () => {
    const loc = ORG_A.ids.location;
    const put = () =>
      api('PUT', `/locations/${loc}/storefront`, ownerA, {
        slug: 'alpha-core',
        displayName: 'Alpha Bistro',
      });
    const publish = (published: boolean) =>
      api('POST', `/locations/${loc}/storefront/publish`, ownerA, { published });
    const plan = (planKey: string) =>
      owners.db
        .update(schema.subscriptions)
        .set({ planKey, status: 'active', trialEndsAt: null })
        .where(eq(schema.subscriptions.orgId, ORG_A.ids.org));
    await plan('core');
    expect((await put()).json().error.code).toBe('NOT_IN_PLAN');
    expect((await api('GET', `/locations/${loc}/storefront`, ownerA)).statusCode).toBe(403);

    await plan('pro');
    expect((await put()).statusCode).toBe(200);
    await api('PUT', `/locations/${loc}/storefront/hours`, ownerA, HOURS);
    expect((await publish(true)).statusCode).toBe(200);

    await plan('core');
    const seen = await api('GET', `/locations/${loc}/storefront`, ownerA);
    expect(seen.json()).toMatchObject({
      entitled: false,
      storefront: { slug: 'alpha-core' },
    });
    expect((await put()).statusCode).toBe(403);
    expect((await publish(false)).statusCode).toBe(200);
    const again = await publish(true);
    expect(again.statusCode).toBe(403);
    expect(again.json().error.code).toBe('NOT_IN_PLAN');
  });

  it('marks a menu item as not shown online', async () => {
    await seedDemoMenu(owners.db, ORG_A.ids.org, ORG_A.ids.business);
    const menu = (await api('GET', `/businesses/${ORG_A.ids.business}/menu`, ownerA)).json();
    const item = menu.items[0];
    expect(item.online).toBe(true);
    const res = await api('PATCH', `/menu-items/${item.id}`, ownerA, { online: false });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().online).toBe(false);
  });
});

describe('public storefront API', () => {
  it('answers the same 404 for unknown, unpublished and malformed addresses, never cached', async () => {
    await api('PUT', `/locations/${ORG_A.ids.location}/storefront`, ownerA, {
      slug: 'alpha-draft',
      displayName: 'Alpha Bistro',
    });
    const answers = await Promise.all(
      ['alpha-draft', 'no-such-place', 'x', '..%2Fadmin', 'ALPHA-DRAFT'].flatMap((s) => [
        pub(s),
        pub(`${s}/menu`),
      ]),
    );
    for (const r of answers) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'No such storefront' } });
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('sends only the allow-listed fields: no ids of the business, staff, costs or internal data', async () => {
    await seedDemoMenu(owners.db, ORG_A.ids.org, ORG_A.ids.business);
    await publish(ownerA, ORG_A.ids.location, 'alpha-camden', 'Alpha Bistro');

    const store = await pub('alpha-camden');
    expect(store.statusCode, store.body).toBe(200);
    expect(Object.keys(store.json()).sort()).toEqual(
      [
        'closedDays',
        'closedReason',
        'currency',
        'description',
        'locationName',
        'name',
        'orderingOpen',
        'phone',
        'pickupLeadMinutes',
        'slug',
        'timezone',
        'tipsEnabled',
        'weekly',
      ].sort(),
    );
    expect(store.headers['cache-control']).toBe('public, max-age=60');
    expect(store.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');

    const menu = await pub('alpha-camden/menu');
    expect(menu.statusCode, menu.body).toBe(200);
    const body = menu.json();
    expect(Object.keys(body)).toEqual(['categories']);
    expect(body.categories.length).toBeGreaterThan(0);
    for (const c of body.categories) {
      expect(Object.keys(c).sort()).toEqual(['id', 'items', 'name']);
      for (const i of c.items) {
        expect(Object.keys(i).sort()).toEqual([...PUBLIC_MENU_ITEM_KEYS].sort());
        for (const g of i.modifierGroups) {
          expect(Object.keys(g).sort()).toEqual([
            'id',
            'maxSelect',
            'minSelect',
            'name',
            'options',
          ]);
          for (const o of g.options)
            expect(Object.keys(o).sort()).toEqual(['id', 'name', 'priceDeltaMinor']);
        }
      }
    }
    for (const r of [store, menu]) {
      const keys = keysOf(r.json());
      for (const k of FORBIDDEN_KEYS) expect(keys.has(k), k).toBe(false);
      for (const s of internalStrings(ORG_A)) expect(r.body, s).not.toContain(s);
      // Revenue account codes and kitchen stations stay inside.
      expect(r.body).not.toMatch(/"(4000|4010|2100|Kitchen|Bar)"/);
    }
  });

  it('never shows items hidden online, 86ed at the location or archived', async () => {
    await seedDemoMenu(owners.db, ORG_A.ids.org, ORG_A.ids.business);
    await publish(ownerA, ORG_A.ids.location, 'alpha-camden', 'Alpha Bistro');
    const names = async () =>
      (await pub('alpha-camden/menu'))
        .json()
        .categories.flatMap((c: { items: { name: string }[] }) => c.items.map((i) => i.name));
    const all = await names();
    const [hidden, eightySixed, archived] = all as [string, string, string];
    const idOf = async (name: string) =>
      (
        await owners.db
          .select({ id: schema.menuItems.id })
          .from(schema.menuItems)
          .where(
            and(
              eq(schema.menuItems.businessId, ORG_A.ids.business),
              eq(schema.menuItems.name, name),
            ),
          )
      )[0]!.id;

    await api('PATCH', `/menu-items/${await idOf(hidden)}`, ownerA, { online: false });
    await owners.db.insert(schema.itemLocationOverrides).values({
      orgId: ORG_A.ids.org,
      businessId: ORG_A.ids.business,
      itemId: await idOf(eightySixed),
      locationId: ORG_A.ids.location,
      isAvailable: false,
    });
    await api('PATCH', `/menu-items/${await idOf(archived)}`, ownerA, { isActive: false });

    const now = await names();
    expect(now).toHaveLength(all.length - 3);
    for (const n of [hidden, eightySixed, archived]) expect(now).not.toContain(n);
  });

  it("keeps businesses apart: one storefront never shows another's menu, ids or people", async () => {
    await seedDemoMenu(owners.db, ORG_A.ids.org, ORG_A.ids.business);
    const bravoItem = await bravoMenu();
    await publish(ownerA, ORG_A.ids.location, 'alpha-camden', 'Alpha Bistro');
    await publish(ownerB, ORG_B.ids.location, 'bravo-quay', 'Bravo Bar');

    const a = await pub('alpha-camden/menu');
    const b = await pub('bravo-quay/menu');
    expect(b.json().categories).toEqual([
      {
        id: expect.any(String),
        name: 'Bravo Burgers',
        items: [
          {
            id: bravoItem,
            photoId: null,
            name: 'Bravo Secret Burger',
            description: 'Only at Bravo',
            priceMinor: 1_850,
            modifierGroups: [],
          },
        ],
      },
    ]);
    expect(a.body).not.toContain('Bravo');
    expect(a.body).not.toContain(bravoItem);
    for (const s of internalStrings(ORG_B)) expect(a.body).not.toContain(s);
    for (const s of internalStrings(ORG_A)) expect(b.body).not.toContain(s);
    expect((await pub('bravo-quay')).json().name).toBe('Bravo Bar');
  });

  it('answers 404 once the plan has no storefront or the organisation is read-only', async () => {
    await publish(ownerA, ORG_A.ids.location, 'alpha-camden', 'Alpha Bistro');
    expect((await pub('alpha-camden')).statusCode).toBe(200);
    const sub = (values: Partial<typeof schema.subscriptions.$inferInsert>) =>
      owners.db
        .update(schema.subscriptions)
        .set(values)
        .where(eq(schema.subscriptions.orgId, ORG_A.ids.org));

    await sub({ planKey: 'core', status: 'active', trialEndsAt: null });
    for (const p of ['alpha-camden', 'alpha-camden/menu']) {
      const r = await pub(p);
      expect(r.statusCode).toBe(404);
      expect(r.json().error.code).toBe('NOT_FOUND');
    }
    await sub({ planKey: 'pro', status: 'cancelled' });
    expect((await pub('alpha-camden')).statusCode).toBe(404);
    await sub({ planKey: 'pro', status: 'active' });
    expect((await pub('alpha-camden')).statusCode).toBe(200);
  });

  it('finds storefronts only through the published-only function; RLS still holds on the tables', async () => {
    await publish(ownerA, ORG_A.ids.location, 'alpha-camden', 'Alpha Bistro');
    await api('PUT', `/locations/${ORG_B.ids.location}/storefront`, ownerB, {
      slug: 'bravo-draft',
      displayName: 'Bravo Bar',
    });
    // The app role sees no storefront rows without a tenant...
    const rows = await runtime.db.execute(sql`select count(*)::int as n from storefronts`);
    expect(rows.rows[0]).toEqual({ n: 0 });
    // ...and the function gives ids of published ones only, nothing else.
    const found = await runtime.db.execute(
      sql`select * from public_storefront_by_slug('alpha-camden')`,
    );
    expect(Object.keys(found.rows[0]!).sort()).toEqual([
      'business_id',
      'location_id',
      'org_id',
      'storefront_id',
    ]);
    const draft = await runtime.db.execute(
      sql`select * from public_storefront_by_slug('bravo-draft')`,
    );
    expect(draft.rows).toHaveLength(0);
  });

  it('is rate limited per client', async () => {
    const limited = await createTestApp({ RATE_LIMIT_ENABLED: 'true' });
    try {
      await limited.app.ready();
      let last = 0;
      for (let i = 0; i < 125; i++) {
        last = (
          await limited.app.inject({ method: 'GET', url: '/api/v1/public/storefronts/nowhere' })
        ).statusCode;
        if (last === 429) break;
      }
      expect(last).toBe(429);
    } finally {
      await limited.app.close();
    }
  });
});

describe('quotes (slice 4)', () => {
  const quote = (slug: string, payload: unknown) =>
    api('POST', `/public/storefronts/${slug}/quotes`, null, payload);
  async function demo() {
    await seedDemoMenu(owners.db, ORG_A.ids.org, ORG_A.ids.business);
    await publish(ownerA, ORG_A.ids.location, 'alpha-camden', 'Alpha Bistro');
    const menu = (await pub('alpha-camden/menu')).json();
    const items = menu.categories.flatMap(
      (c: {
        items: { id: string; name: string; priceMinor: number; modifierGroups: unknown[] }[];
      }) => c.items,
    );
    return { items };
  }

  it('prices the basket from the menu with tax per line, and lists pickup slots; never cached', async () => {
    const { items } = await demo();
    const plain = items.find((i: { modifierGroups: unknown[] }) => i.modifierGroups.length === 0);
    const res = await quote('alpha-camden', {
      lines: [
        { menuItemId: plain.id, quantity: 3, note: 'extra napkins' },
        { menuItemId: items[0].id, quantity: 1, modifierOptionIds: [] },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const q = res.json();
    expect(Object.keys(q).sort()).toEqual(
      [
        'lines',
        'pickupAt',
        'pickupMoved',
        'problems',
        'slots',
        'subtotalMinor',
        'taxMinor',
        'totalMinor',
      ].sort(),
    );
    const line = q.lines.find((l: { index: number }) => l.index === 0);
    expect(line).toMatchObject({
      menuItemId: plain.id,
      name: plain.name,
      quantity: 3,
      unitPriceMinor: plain.priceMinor,
      note: 'extra napkins',
      netMinor: plain.priceMinor * 3,
      taxMinor: computeTax(plain.priceMinor * 3, 88_750).taxMinor,
    });
    for (const l of q.lines) expect(l.netMinor + l.taxMinor).toBe(l.grossMinor);
    const sum = (k: 'netMinor' | 'taxMinor') =>
      q.lines.reduce((s: number, l: Record<string, number>) => s + l[k]!, 0);
    expect(q.subtotalMinor).toBe(sum('netMinor'));
    expect(q.taxMinor).toBe(sum('taxMinor'));
    expect(q.totalMinor).toBe(q.subtotalMinor + q.taxMinor);
    // Open 11:30-22:00 every day: tomorrow at least has slots, the first one is chosen.
    expect(q.slots.length).toBeGreaterThan(0);
    expect(q.pickupAt).toBe(q.slots[0].startsAt);
    for (const k of FORBIDDEN_KEYS) expect(keysOf(q).has(k), k).toBe(false);
  });

  it('never takes a price from the browser and refuses oversized baskets', async () => {
    const { items } = await demo();
    const line = { menuItemId: items[0].id, quantity: 1 };
    const sneaky = await quote('alpha-camden', { lines: [{ ...line, priceMinor: 1 }] });
    expect(sneaky.statusCode).toBe(400);
    expect((await quote('alpha-camden', { lines: [], pickupAt: null })).statusCode).toBe(400);
    expect((await quote('alpha-camden', { lines: Array(51).fill(line) })).statusCode).toBe(400);
    expect((await quote('alpha-camden', { lines: [{ ...line, quantity: 51 }] })).statusCode).toBe(
      400,
    );
    const huge = await quote('alpha-camden', { lines: [{ ...line, note: 'x'.repeat(40_000) }] });
    expect([400, 413]).toContain(huge.statusCode);
  });

  it("lists items hidden online and another business's items as unavailable, without naming them", async () => {
    const { items } = await demo();
    const bravoItem = await bravoMenu();
    const [hidden] = items;
    await api('PATCH', `/menu-items/${hidden.id}`, ownerA, { online: false });
    const res = await quote('alpha-camden', {
      lines: [
        { menuItemId: hidden.id, quantity: 1 },
        { menuItemId: bravoItem, quantity: 1 },
        { menuItemId: items[1].id, quantity: 1 },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    const q = res.json();
    expect(q.problems).toEqual([
      {
        index: 0,
        menuItemId: hidden.id,
        code: 'ITEM_UNAVAILABLE',
        message: 'This item is not available right now',
      },
      {
        index: 1,
        menuItemId: bravoItem,
        code: 'ITEM_UNAVAILABLE',
        message: 'This item is not available right now',
      },
    ]);
    expect(q.lines.map((l: { index: number }) => l.index)).toEqual([2]);
    expect(res.body).not.toContain('Bravo');
    expect(res.body).not.toContain(hidden.name);
  });

  it('is refused at a Relay location whose Relay is out of reach, and for unknown storefronts', async () => {
    const { items } = await demo();
    const body = { lines: [{ menuItemId: items[0].id, quantity: 1 }] };
    const [relay] = await owners.db
      .insert(schema.devices)
      .values({
        orgId: ORG_A.ids.org,
        businessId: ORG_A.ids.business,
        locationId: ORG_A.ids.location,
        name: 'Back office Relay',
        kind: 'relay',
        tokenHash: 'relay-token-hash-storefront-test',
        lastSeenAt: new Date(Date.now() - 10 * 60_000),
      })
      .returning();
    const off = await quote('alpha-camden', body);
    expect(off.statusCode).toBe(409);
    expect(off.json().error.code).toBe('LOCATION_OFFLINE');
    expect(off.json().error.message).toMatch(/system is offline/);
    expect(off.body).not.toContain('Back office Relay');
    expect((await pub('alpha-camden')).json()).toMatchObject({
      orderingOpen: false,
      closedReason: 'offline',
    });

    // Seen in the last 2 minutes: open (slice 7: the Relay takes the orders); unseen for longer: closed again.
    await owners.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.devices.id, relay!.id));
    expect((await quote('alpha-camden', body)).statusCode).toBe(200);
    expect((await pub('alpha-camden')).json()).toMatchObject({
      orderingOpen: true,
      closedReason: null,
    });
    await owners.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date(Date.now() - 3 * 60_000) })
      .where(eq(schema.devices.id, relay!.id));
    expect((await quote('alpha-camden', body)).statusCode).toBe(409);
    await owners.db
      .update(schema.devices)
      .set({ revokedAt: new Date() })
      .where(eq(schema.devices.id, relay!.id));
    expect((await quote('alpha-camden', body)).statusCode).toBe(200);
    expect((await pub('alpha-camden')).json().orderingOpen).toBe(true);

    const unknown = await quote('nowhere-at-all', body);
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe('NOT_FOUND');
  });
});
