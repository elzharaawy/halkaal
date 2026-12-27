import { schema } from '@tably/db/pg';
import {
  inventoryTables,
  reportCsv,
  valueByOwnCategory,
  type InventoryReport,
  type StockCategories,
} from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { migrationsFolder } from '@tably/db/migrations';
import * as fc from 'fast-check';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

// The business's own stock categories (docs/phase-8-plan.md §5): they group and never touch money, so whatever is done to
// them, their values add up to the stock list and to 1200 + 1210 + 1220.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owned = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc } = ORG_A.ids;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owned.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

type Method = 'GET' | 'POST' | 'PATCH';
const api = (method: Method, url: string, payload?: unknown, token = owner) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const refused = async (res: Promise<Awaited<ReturnType<typeof api>>>, status: number) => {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json().error.code as string;
};
const add = async (name: string) =>
  (await ok(await api('POST', `/businesses/${biz}/stock-categories`, { name }), 201)).id as string;
const list = async (locationId?: string, token = owner): Promise<StockCategories> =>
  ok(
    await api(
      'GET',
      `/businesses/${biz}/stock-categories${locationId ? `?locationId=${locationId}` : ''}`,
      undefined,
      token,
    ),
  );
const venue = async (name: string) =>
  (
    await ok(
      await api('POST', '/locations', { businessId: biz, name, timezone: 'America/New_York' }),
      201,
    )
  ).id as string;

let made = 0;
/** An item with stock on the shelf, on the books against 3900. */
const item = async (o: {
  category?: string | null;
  type?: string;
  valueMinor?: number;
  at?: string;
}) =>
  (
    await ok(
      await api('POST', `/businesses/${biz}/stock-items`, {
        id: randomUUID(),
        name: `Item ${++made}`,
        category: o.type ?? 'food',
        baseUnit: 'g',
        categoryId: o.category ?? null,
        ...(o.valueMinor
          ? { opening: { locationId: o.at ?? loc, qtyMilli: 1_000_000, valueMinor: o.valueMinor } }
          : {}),
      }),
      201,
    )
  ).id as string;

const sumOf = (c: StockCategories) =>
  c.categories.reduce((s, x) => s + x.valueMinor, 0) + c.none.valueMinor;
/** 1200 + 1210 + 1220, for one venue or the business. */
async function books(locationId?: string) {
  const { rows } = await owned.db.execute<{ v: string }>(sql`
    select coalesce(sum(jl.debit_minor - jl.credit_minor), 0) as v from journal_lines jl
    join journal_entries e on e.id = jl.entry_id join accounts a on a.id = jl.account_id
    where e.business_id = ${biz} and a.code in ('1200', '1210', '1220')
      ${locationId ? sql`and e.location_id = ${locationId}` : sql``}`);
  return Number(rows[0]!.v);
}
async function expectWhole(venues: string[]) {
  const all = await list();
  expect(sumOf(all)).toBe(all.stockValueMinor);
  expect(sumOf(all)).toBe(await books());
  for (const v of venues) {
    const one = await list(v);
    expect(sumOf(one)).toBe(one.stockValueMinor);
    expect(sumOf(one)).toBe(await books(v));
  }
}
const written = async () => {
  const { rows } = await owned.db.execute<{ n: string }>(sql`
    select (select count(*) from journal_entries) || '/' || (select count(*) from journal_lines) || '/'
      || (select count(*) from stock_movements) as n`);
  return rows[0]!.n;
};

describe('the categories add up to the stock value', () => {
  it('for random items and moves, per venue and in all, and none of it posts anything', async () => {
    const second = await venue('Second');
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            category: fc.integer({ min: -1, max: 2 }),
            type: fc.constantFrom('food', 'beverage', 'packaging'),
            valueMinor: fc.integer({ min: 0, max: 5_000_00 }),
            elsewhere: fc.boolean(),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.array(
          fc.record({
            what: fc.constantFrom('rename', 'move', 'merge', 'archiveItem', 'restore'),
            from: fc.integer({ min: 0, max: 2 }),
            to: fc.integer({ min: -1, max: 2 }),
          }),
          { maxLength: 5 },
        ),
        async (items, steps) => {
          const ids = [];
          for (const n of ['A', 'B', 'C']) ids.push(await add(`${n} ${randomUUID().slice(0, 8)}`));
          const stock: string[] = [];
          for (const i of items)
            stock.push(
              await item({
                category: ids[i.category] ?? null,
                type: i.type,
                valueMinor: i.valueMinor,
                at: i.elsewhere ? second : loc,
              }),
            );
          await expectWhole([loc, second]);
          const before = await written();
          for (const [n, s] of steps.entries()) {
            const id = ids[s.from]!;
            if (s.what === 'rename')
              await api('PATCH', `/stock-categories/${id}`, { name: `R ${n} ${id.slice(-6)}` });
            if (s.what === 'move' || s.what === 'merge')
              await api('POST', `/stock-categories/${id}/move-items`, {
                toCategoryId: ids[s.to] ?? null,
                archive: s.what === 'merge',
              });
            if (s.what === 'archiveItem')
              await api('PATCH', `/stock-items/${stock[s.from % stock.length]!}`, {
                isActive: false,
              });
            if (s.what === 'restore')
              await api('PATCH', `/stock-categories/${id}`, { isActive: true });
          }
          await expectWhole([loc, second]);
          expect(await written()).toBe(before);
          // An archived category never holds an item in use.
          for (const c of (await list()).categories)
            if (!c.isActive) expect(c.items, c.name).toBe(0);
        },
      ),
      { numRuns: 8 },
    );
  }, 90_000);

  it('the stock value report shows the same, and its CSV keeps its columns', async () => {
    const dry = await add('Dry goods');
    await item({ category: dry, valueMinor: 1_200_00 });
    await item({ category: dry, type: 'packaging', valueMinor: 34_56 });
    await item({ valueMinor: 7_89 });
    const report: InventoryReport = await ok(
      await api('GET', `/locations/${loc}/inventory-report?range=7d`),
    );
    const groups = valueByOwnCategory(report.items);
    expect(groups.map((g) => [g.name, g.items, g.valueMinor])).toEqual([
      ['Dry goods', 2, 1_234_56],
      ['No category', 1, 7_89],
    ]);
    const page = await list(loc);
    expect(page.categories[0]).toMatchObject({ items: 2, valueMinor: 1_234_56 });
    expect(page.none).toMatchObject({ items: 1, valueMinor: 7_89 });
    const tables = inventoryTables(report, 'value');
    const csv = reportCsv(tables);
    expect(csv).toContain('Stock item,Category,Area,On hand,Average cost,Value,Par,Below par');
    expect(csv).not.toContain('Dry goods');
    const files = tables.filter((t) => t.only !== 'csv');
    expect(files[0]!.rows.at(-1)!.cells[2]).toMatchObject({ minor: 1_242_45 });
  });
});

describe('changing the list', () => {
  it('renames one row, joins a name whatever its case, and keeps who and when', async () => {
    const id = await add('  Meats ');
    const flour = await item({ category: id, valueMinor: 500 });
    expect(
      await refused(api('POST', `/businesses/${biz}/stock-categories`, { name: 'mEATS' }), 409),
    ).toBe('CATEGORY_EXISTS');
    const dairy = await add('Dairy');
    expect(await refused(api('PATCH', `/stock-categories/${id}`, { name: 'dairy' }), 409)).toBe(
      'CATEGORY_EXISTS',
    );
    await ok(await api('PATCH', `/stock-categories/${id}`, { name: 'Meat and fish' }));
    const items = (await ok(await api('GET', `/businesses/${biz}/stock-items`))).items;
    expect(items.find((i: { id: string }) => i.id === flour)).toMatchObject({
      categoryId: id,
      ownCategory: 'Meat and fish',
    });
    const { changes } = await list();
    expect(changes.map((c) => [c.kind, c.before, c.after, c.byName])).toEqual([
      ['renamed', 'Meats', 'Meat and fish', 'Alice Alpha'],
      ['added', null, 'Dairy', 'Alice Alpha'],
      ['added', null, 'Meats', 'Alice Alpha'],
    ]);
    // An unchanged name is no change; a change of case is.
    await ok(await api('PATCH', `/stock-categories/${dairy}`, { name: 'Dairy' }));
    await ok(await api('PATCH', `/stock-categories/${dairy}`, { name: 'DAIRY' }));
    expect((await list()).changes).toHaveLength(4);
    await expectPgError(
      owned.db.execute(sql`update stock_category_changes set by_name = 'x'`),
      /never change|immutable|insert-only|cannot/i,
    );
  });

  it('an unused category archives, a used one does not until its items have moved', async () => {
    const [a, b] = [await add('A'), await add('B')];
    const kept = await item({ category: a, valueMinor: 42_00 });
    const used = await item({ category: a, valueMinor: 10_00 });
    await ok(await api('PATCH', `/stock-items/${kept}`, { isActive: false }));
    expect(await refused(api('PATCH', `/stock-categories/${a}`, { isActive: false }), 409)).toBe(
      'CATEGORY_IN_USE',
    );
    const after = await ok(
      await api('POST', `/stock-categories/${a}/move-items`, { toCategoryId: b, archive: true }),
    );
    // The archived item stays where it was, and its value with it.
    expect(after).toMatchObject({ isActive: false, items: 0, archivedItems: 1, valueMinor: 42_00 });
    const page = await list();
    expect(page.changes.slice(0, 2)).toMatchObject([
      { kind: 'archived', before: 'A' },
      { kind: 'items_moved', before: 'A', after: 'B', items: 1 },
    ]);
    // Nothing joins an archived category: not an item, not the archived item coming back, not a move.
    for (const body of [{ categoryId: a }, { ownCategory: 'a' }])
      expect(await refused(api('PATCH', `/stock-items/${used}`, body), 409)).toBe(
        'CATEGORY_ARCHIVED',
      );
    expect(await refused(api('PATCH', `/stock-items/${kept}`, { isActive: true }), 409)).toBe(
      'CATEGORY_ARCHIVED',
    );
    // What today's form sends for an archived item in it: nothing moves, so it saves.
    await ok(await api('PATCH', `/stock-items/${kept}`, { categoryId: a, isActive: false }));
    expect(
      await refused(api('POST', `/stock-categories/${b}/move-items`, { toCategoryId: a }), 409),
    ).toBe('CATEGORY_ARCHIVED');
    expect(
      await refused(api('POST', `/stock-categories/${b}/move-items`, { toCategoryId: b }), 400),
    ).toBe('SAME_CATEGORY');
    await ok(await api('PATCH', `/stock-categories/${a}`, { isActive: true }));
    await ok(await api('PATCH', `/stock-items/${kept}`, { isActive: true }));
    await ok(await api('PATCH', `/stock-categories/${b}`, { name: 'Bee' }));
    await ok(await api('POST', `/stock-categories/${b}/move-items`, { toCategoryId: null }));
    expect((await list()).none.items).toBe(1);
  });

  it('two people at once: one category per name, and no item slips into one being archived', async () => {
    const both = await Promise.all([
      api('POST', `/businesses/${biz}/stock-categories`, { name: 'Wine' }),
      api('POST', `/businesses/${biz}/stock-categories`, { name: 'wine' }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect((await list()).categories).toHaveLength(1);
    const items = await Promise.all([1, 2, 3].map(() => item({})));
    for (let i = 0; i < 4; i++) {
      const id = await add(`Race ${i}`);
      await Promise.all([
        api('PATCH', `/stock-categories/${id}`, { isActive: false }),
        ...items.map((x) => api('PATCH', `/stock-items/${x}`, { categoryId: id })),
      ]);
      const c = (await list()).categories.find((x) => x.id === id)!;
      expect(c.isActive || c.items === 0).toBe(true);
      await api('POST', `/stock-categories/${id}/move-items`, { toCategoryId: null });
    }
  });

  it('the form before phase 8 still works: a name joins its category or adds it', async () => {
    const body = (name: string, ownCategory: string) => ({
      name,
      category: 'food',
      baseUnit: 'g',
      ownCategory,
    });
    const a = await ok(
      await api('POST', `/businesses/${biz}/stock-items`, body('Salt', 'Dry goods')),
      201,
    );
    const b = await ok(
      await api('POST', `/businesses/${biz}/stock-items`, body('Rice', 'dry  GOODS')),
      201,
    );
    expect(b).toMatchObject({ categoryId: a.categoryId, ownCategory: 'Dry goods' });
    const c = await ok(await api('PATCH', `/stock-items/${b.id}`, { ownCategory: null }));
    expect(c).toMatchObject({ categoryId: null, ownCategory: null });
  });
});

describe('access', () => {
  const person = async (name: string, roleKey: string, locationId?: string) => {
    const email = `${name}@alpha.test`;
    await ok(
      await api('POST', '/staff', {
        displayName: name,
        roleKey,
        email,
        password: 'member-password-1',
        ...(locationId ? { locationId } : {}),
      }),
      201,
    );
    return loginAs(ctx.app, email, 'member-password-1');
  };

  it('its own permission, for the whole business; one venue sees its own values only', async () => {
    const second = await venue('Second');
    const id = await add('Wine');
    await item({ category: id, valueMinor: 100_00 });
    await item({ category: id, valueMinor: 900_00, at: second });
    const local = await person('lou', 'manager', loc);
    const seen = await list(undefined, local);
    expect(seen.locationId).toBe(loc);
    expect(seen.categories[0]!.valueMinor).toBe(100_00);
    expect(
      await refused(
        api('GET', `/businesses/${biz}/stock-categories?locationId=${second}`, undefined, local),
        403,
      ),
    ).toBe('OUT_OF_SCOPE');
    expect(await refused(api('PATCH', `/stock-categories/${id}`, { name: 'X' }, local), 403)).toBe(
      'OUT_OF_SCOPE',
    );
    // A role without the permission: may put an item in a category, not make one.
    const { db } = owned;
    const [role] = await db
      .insert(schema.roles)
      .values({
        orgId: org,
        key: 'custom-1',
        name: 'Storekeeper',
        permissions: ['inventory:view', 'inventory:manage'],
      })
      .returning();
    const plain = await person('kim', 'manager');
    await db
      .update(schema.memberships)
      .set({ roleId: role!.id })
      .where(
        and(
          eq(schema.memberships.orgId, org),
          sql`user_id in (select id from users where email = 'kim@alpha.test')`,
        ),
      );
    for (const [m, url, body] of [
      ['POST', `/businesses/${biz}/stock-categories`, { name: 'New' }],
      ['PATCH', `/stock-categories/${id}`, { name: 'New' }],
      ['POST', `/stock-categories/${id}/move-items`, { toCategoryId: null }],
      [
        'POST',
        `/businesses/${biz}/stock-items`,
        { name: 'N', category: 'food', baseUnit: 'g', ownCategory: 'New' },
      ],
    ] as const)
      expect((await api(m, url, body, plain)).statusCode, url).toBe(403);
    await ok(
      await api(
        'POST',
        `/businesses/${biz}/stock-items`,
        { name: 'N', category: 'food', baseUnit: 'g', ownCategory: 'WINE' },
        plain,
      ),
      201,
    );
    await list(undefined, plain);
  });

  it("another organisation's and another business's categories are not there", async () => {
    const id = await add('Wine');
    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('PATCH', `/stock-categories/${id}`, { name: 'X' }, bravo)).statusCode).toBe(
      404,
    );
    const [other] = await owned.db
      .insert(schema.businesses)
      .values({ orgId: org, name: 'Other', countryCode: 'US', currency: 'USD' })
      .returning();
    const [foreign] = await owned.db
      .insert(schema.stockCategories)
      .values({ orgId: org, businessId: other!.id, name: 'Foreign' })
      .returning();
    const mine = await item({});
    expect(
      await refused(api('PATCH', `/stock-items/${mine}`, { categoryId: foreign!.id }), 400),
    ).toBe('INVALID_REFERENCE');
    expect(
      await refused(
        api('POST', `/stock-categories/${id}/move-items`, { toCategoryId: foreign!.id }),
        400,
      ),
    ).toBe('INVALID_REFERENCE');
    // The database refuses it too.
    await expectPgError(
      owned.db
        .update(schema.stockItems)
        .set({ categoryId: foreign!.id })
        .where(eq(schema.stockItems.id, mine)),
      /stock_items_own_category_fk/,
    );
  });
});

describe('the migration of the texts items carried', () => {
  const block = readFileSync(`${migrationsFolder('pg')}/0139_stock_categories_rules.sql`, 'utf8')
    .split('--> statement-breakpoint')
    .find((s) => s.includes('INSERT INTO stock_categories'))!;

  it('one category per text whatever its case and blanks; nothing else changes; a second run does nothing', async () => {
    const texts = [
      'Dry goods',
      'dry goods ',
      'Dry  goods',
      'DRY GOODS',
      'Dry goods',
      ' Meats',
      '',
      '  ',
      null,
    ];
    const ids: string[] = [];
    for (const _ of texts) ids.push(await item({ valueMinor: 123_45 }));
    const { db } = owned;
    for (const [i, own] of texts.entries())
      await db.execute(sql`update stock_items set own_category = ${own} where id = ${ids[i]!}`);
    const state = async () =>
      (
        await db.execute(sql`
          select (select md5(string_agg(t::text, '|' order by t.location_id, t.stock_item_id)) from stock_levels t) as levels,
            (select md5(string_agg(t::text, '|' order by t.id)) from stock_movements t) as movements,
            (select md5(string_agg(t::text, '|' order by t.id)) from journal_lines t) as lines,
            (select md5(string_agg(coalesce(own_category, '-'), '|' order by id)) from stock_items) as texts`)
      ).rows[0];
    const before = await state();
    await db.execute(sql.raw(block));
    expect(await state()).toEqual(before);
    const rows = await db
      .select({ id: schema.stockItems.id, name: schema.stockCategories.name })
      .from(schema.stockItems)
      .leftJoin(
        schema.stockCategories,
        eq(schema.stockCategories.id, schema.stockItems.categoryId),
      );
    const nameOf = new Map(rows.map((r) => [r.id, r.name]));
    expect(ids.map((id) => nameOf.get(id))).toEqual([
      ...Array<string>(5).fill('Dry goods'),
      'Meats',
      null,
      null,
      null,
    ]);
    await db.execute(sql.raw(block));
    expect(await db.select().from(schema.stockCategories)).toHaveLength(2);
    expect(await state()).toEqual(before);
    await expectWhole([loc]);
  });
});
