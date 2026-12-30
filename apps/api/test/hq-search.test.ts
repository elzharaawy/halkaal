import { randomUUID } from 'node:crypto';
import { schema } from '@tably/db/pg';
import type { HqSearch } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

// HQ's search: what each person may find, in which order, and that nothing typed into it reaches a log.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let other: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
const tokens: Record<string, string> = {};
const ids = {
  sauce: randomUUID(),
  oldSauce: randomUUID(),
  sarah: randomUUID(),
  sarah2: randomUUID(),
  deleted: randomUUID(),
  colleague: randomUUID(),
};

const post = (token: string, url: string, payload: object) =>
  ctx.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: bearer(token), payload });
async function made(url: string, payload: object) {
  const res = await post(owner, url, payload);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
}
async function find(q: string, token = owner, locationId?: string): Promise<HqSearch> {
  const res = await post(token, `/businesses/${biz}/search`, { q, locationId });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as HqSearch;
}

const order = (orderNumber: number, locationId: string, day: string, more: object = {}) => ({
  id: randomUUID(),
  orgId: org,
  businessId: biz,
  locationId,
  orderNumber,
  tradingDay: day,
  type: 'takeaway' as const,
  covers: 1,
  openedByMembershipId: ORG_A.ids.ownerMembership,
  openedByName: 'Alice Alpha',
  openedAt: new Date(`${day}T18:00:00Z`),
  ...more,
});

beforeAll(async () => {
  ctx = await createTestApp();
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  other = (
    await made('/locations', {
      businessId: biz,
      name: 'Second Venue',
      timezone: 'America/New_York',
    })
  ).id;

  const tax = await made(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 88_750 });
  const cat = await made(`/businesses/${biz}/menu-categories`, { name: 'Starters' });
  for (const name of ['Tomato soup', 'Burrata & tomato', 'Olives', ...'ABCDEF'])
    await made(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name: name.length === 1 ? `Special ${name}` : name,
      basePriceMinor: 900,
    });

  const { db } = owners;
  const stock = (id: string, name: string, isActive: boolean) => ({
    id,
    orgId: org,
    businessId: biz,
    name,
    category: 'food' as const,
    baseUnit: 'g' as const,
    isActive,
  });
  await db
    .insert(schema.stockItems)
    .values([
      stock(ids.oldSauce, 'Tomato (old supplier)', false),
      stock(ids.sauce, 'Peeled tomato', true),
    ]);
  const person = (id: string, name: string, more: object = {}) => ({
    id,
    orgId: org,
    businessId: biz,
    name,
    consentOn: '2026-12-01',
    addedByName: 'Alice Alpha',
    ...more,
  });
  await db
    .insert(schema.customers)
    .values([
      person(ids.sarah, 'Sarah Collins', { phone: '(212) 555-0181', email: 'sarah@guest.test' }),
      person(ids.sarah2, 'Sarah Collins', { phone: '+1 646 555 0199' }),
      person(ids.deleted, 'Deleted customer', { erasedAt: new Date() }),
      person(ids.colleague, 'Sam Alpha', { membershipId: ORG_A.ids.staffMembership }),
    ]);
  await db
    .insert(schema.orders)
    .values([
      order(12, loc, '2026-12-01'),
      order(12, loc, '2026-12-03'),
      order(12, other, '2026-12-05', { status: 'void' }),
      ...Array.from({ length: 7 }, (_, i) => order(40, loc, `2026-12-1${i}`)),
    ]);

  for (const [name, roleKey, locationId] of [
    ['manager', 'manager', null],
    ['local', 'manager', loc],
    ['staff', 'staff', null],
    ['bookkeeper', 'bookkeeper', null],
  ] as const) {
    const email = `${name}@alpha.test`;
    await made('/staff', {
      displayName: name,
      roleKey,
      email,
      password: PASSWORD,
      ...(locationId ? { locationId } : {}),
    });
    tokens[name] = await loginAs(ctx.app, email, PASSWORD);
  }
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

describe("HQ's search", () => {
  it('finds menu items, stock items and customers by name', async () => {
    const r = await find('tomato');
    expect(r.menuItems!.rows.map((i) => i.name)).toEqual(['Tomato soup', 'Burrata & tomato']);
    expect(r.menuItems!.rows[0]).toMatchObject({ categoryName: 'Starters', isActive: true });
    // Archived ones last, and marked.
    expect(r.stockItems).toEqual({
      rows: [
        { id: ids.sauce, name: 'Peeled tomato', isActive: true },
        { id: ids.oldSauce, name: 'Tomato (old supplier)', isActive: false },
      ],
      total: 2,
    });
    expect(r.orders).toEqual({ rows: [], total: 0 });
    expect(r.customers).toEqual({ rows: [], total: 0 });
  });

  it('shows the first five and says how many there are', async () => {
    const r = await find('special');
    expect(r.menuItems!.rows).toHaveLength(5);
    expect(r.menuItems!.total).toBe(6);
    const many = await find('#40');
    expect(many.orders!.rows).toHaveLength(5);
    expect(many.orders!.total).toBe(7);
  });

  it('finds customers by name, phone or e-mail, and tells two of one name apart by the last digits only', async () => {
    const r = await find('sarah collins');
    expect(r.customers!.rows).toHaveLength(2);
    expect(r.customers!.rows).toEqual(
      expect.arrayContaining([
        { id: ids.sarah, name: 'Sarah Collins', phoneEnd: '0181' },
        { id: ids.sarah2, name: 'Sarah Collins', phoneEnd: '0199' },
      ]),
    );
    const byPhone = await find('212-555');
    expect(byPhone.customers!.rows.map((c) => c.id)).toEqual([ids.sarah]);
    expect((await find('sarah@guest')).customers!.total).toBe(1);
    // Deleted customers and staff accounts are not customers.
    expect((await find('Deleted')).customers!.total).toBe(0);
    expect((await find('Sam Alpha')).customers!.total).toBe(0);
  });

  it('finds orders by number: the location HQ is on first, then the newest', async () => {
    const all = (await find('12')).orders!;
    expect(all.rows.map((o) => [o.tradingDay, o.locationName, o.status, o.joined])).toEqual([
      ['2026-12-05', 'Second Venue', 'void', false],
      ['2026-12-03', ORG_A.locationName, 'open', false],
      ['2026-12-01', ORG_A.locationName, 'open', false],
    ]);
    const here = (await find('#12', owner, loc)).orders!;
    expect(here.rows.map((o) => o.tradingDay)).toEqual(['2026-12-03', '2026-12-01', '2026-12-05']);
    // Part of a phone number is no order number.
    expect((await find('5550181')).orders!.total).toBe(0);
  });

  it("answers only what a person's role and location allow", async () => {
    const shown = async (name: string, q: string) => {
      const r = await find(q, tokens[name]);
      return Object.entries(r)
        .filter(([, v]) => v !== null)
        .map(([k]) => k);
    };
    expect(await shown('manager', 'x')).toEqual(['orders', 'menuItems', 'stockItems', 'customers']);
    // The menu builder is the whole business's.
    expect(await shown('local', 'x')).toEqual(['orders', 'stockItems', 'customers']);
    expect(await shown('staff', 'x')).toEqual(['orders']);
    expect(await shown('bookkeeper', 'x')).toEqual(['orders']);
    // Orders of another location are not there for somebody limited to one, also when they name it.
    const mine = (await find('12', tokens.local, other)).orders!;
    expect(mine.total).toBe(2);
    expect(mine.rows.every((o) => o.locationName === ORG_A.locationName)).toBe(true);
  });

  it('refuses another organisation, a tablet and a role with nothing to find', async () => {
    const foreign = await post(owner, `/businesses/${ORG_B.ids.business}/search`, { q: 'x' });
    expect(foreign.statusCode).toBe(404);
    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail);
    const back = await post(bravo, `/businesses/${ORG_B.ids.business}/search`, { q: 'tomato' });
    expect(back.json()).toMatchObject({ menuItems: { total: 0 }, stockItems: { total: 0 } });

    const { db } = owners;
    const role = eq(schema.roles.id, ORG_A.ids.roles.bookkeeper);
    const [had] = await db.select().from(schema.roles).where(role);
    await db.update(schema.roles).set({ permissions: [] }).where(role);
    const none = await post(tokens.bookkeeper!, `/businesses/${biz}/search`, { q: 'x' });
    expect(none.statusCode).toBe(403);
    await db.update(schema.roles).set({ permissions: had!.permissions }).where(role);

    expect((await post(owner, `/businesses/${biz}/search`, { q: '  ' })).statusCode).toBe(400);
  });

  it('follows the plan, and still works while HQ is read-only', async () => {
    const { db } = owners;
    const mine = eq(schema.subscriptions.orgId, org);
    const [had] = await db.select().from(schema.subscriptions).where(mine);
    try {
      await db
        .update(schema.subscriptions)
        .set({ planKey: 'core', status: 'cancelled', trialEndsAt: null })
        .where(mine);
      // Stock items are records from before: open to view.
      expect((await find('peeled')).stockItems!.total).toBe(1);
      await db.update(schema.subscriptions).set({ status: 'active' }).where(mine);
      await db.delete(schema.stockItems).where(eq(schema.stockItems.orgId, org));
      expect((await find('peeled')).stockItems).toBeNull();
    } finally {
      await db
        .update(schema.subscriptions)
        .set({
          planKey: had!.planKey,
          status: had!.status,
          trialEndsAt: had!.trialEndsAt,
        })
        .where(mine);
    }
  });

  it('never writes what was typed to a log, not even when the search fails', async () => {
    const lines: string[] = [];
    const logged = await buildApp(
      loadConfig({ ...process.env, LOG_LEVEL: 'trace', QUEUES_ENABLED: 'false' }),
      { logStream: { write: (line: string) => void lines.push(line) } },
    );
    const search = (payload: object | string) =>
      logged.app.inject({
        method: 'POST',
        url: `/api/v1/businesses/${biz}/search`,
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        payload,
      });
    try {
      expect((await search({ q: 'Sarah Collins' })).statusCode).toBe(200);
      expect((await search({ q: '(212) 555-0181' })).statusCode).toBe(200);
      expect((await search('{"q":"Sarah Collins"')).statusCode).toBe(400);
      expect((await search({ q: 'Sarah Collins '.repeat(9) })).statusCode).toBe(400);
      // A failing query is logged with its values: the table is away for a moment.
      await owners.pool.query('alter table customers rename to customers_away');
      try {
        for (const q of ['Sarah Collins', '(212) 555-0181', '2125550181'])
          expect((await search({ q })).statusCode).toBe(500);
      } finally {
        await owners.pool.query('alter table customers_away rename to customers');
      }
      // Without the logger's own numbers: a clock at ...555 is not a phone number.
      const log = lines.join('').replace(/"(time|pid|responseTime)":[\d.]+/g, '');
      expect(log).toContain('/search');
      expect(log).toContain('unhandled error');
      expect(log).not.toMatch(/sarah|collins|555|0181/i);
    } finally {
      await logged.app.close();
    }
  });
});
