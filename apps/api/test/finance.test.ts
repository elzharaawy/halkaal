import { journalRef } from '@tably/domain';
import { EXPENSE_CATEGORY_CODES } from '@tably/ledger';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const post = async (path: string, body: unknown, token = owner) =>
  ok(await api('POST', path, token, body), 201);

type Account = {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  isBuiltIn: boolean;
  isActive: boolean;
  balanceMinor: number;
  reportGroup: string | null;
};
const chart = async (token = owner) =>
  (await ok(await api('GET', `/businesses/${biz}/accounts`, token))).accounts as Account[];
const byCode = async (code: string) => (await chart()).find((a) => a.code === code)!;

let food: string;
let tax: string;
let pizza: string;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  tax = (await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 }))
    .id;
  food = (await post(`/businesses/${biz}/menu-categories`, { name: 'Food' })).id;
  pizza = (
    await post(`/businesses/${biz}/menu-items`, {
      categoryId: food,
      taxCategoryId: tax,
      name: 'Margherita',
      basePriceMinor: 1_500,
      modifierGroupIds: [],
    })
  ).id;
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** One Margherita, sent and paid by card: $15.00 + $1.33 tax. */
async function sell(menuItemId = pizza) {
  let order = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  order = await post(`/orders/${order.id}/lines`, { course: 1, menuItemId }, staff);
  order = (
    await ok(await api('POST', `/orders/${order.id}/send`, staff, { version: order.version }))
  ).order;
  await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor },
    staff,
  );
  return order as { id: string; orderNumber: number; totalMinor: number; tradingDay: string };
}

async function member(roleKey: string, email: string, locationId?: string) {
  await post('/staff', {
    displayName: email,
    roleKey,
    email,
    password: 'member-password-1',
    ...(locationId ? { locationId } : {}),
  });
  return loginAs(ctx.app, email, 'member-password-1');
}

describe('finance access (decision 7)', () => {
  it('needs finance:view and the whole business', async () => {
    const bookkeeper = await member('bookkeeper', 'books@alpha.test');
    expect((await chart(bookkeeper)).length).toBeGreaterThan(10);

    const manager = await member('manager', 'mgr@alpha.test', loc);
    const denied = await api('GET', `/businesses/${biz}/accounts`, manager);
    expect(denied.statusCode).toBe(403);
    // A manager cannot hand out the books either.
    const grant = await api('POST', '/staff', manager, {
      displayName: 'B',
      roleKey: 'bookkeeper',
      locationId: loc,
      email: 'b2@alpha.test',
      password: 'member-password-1',
    });
    expect(grant.statusCode).toBe(403);

    const local = await member('bookkeeper', 'local@alpha.test', loc);
    const scoped = await api('GET', `/businesses/${biz}/trial-balance?asOf=2026-12-31`, local);
    expect(scoped.statusCode).toBe(403);
    expect(scoped.json().error.code).toBe('OUT_OF_SCOPE');
  });
});

describe('chart of accounts', () => {
  it('marks system and built-in accounts and guards them', async () => {
    const accounts = await chart();
    const system = accounts.filter((a) => a.isSystem).map((a) => a.code);
    expect(system).toEqual([
      '1010',
      '1020',
      '1050',
      '1060',
      '1200',
      '1210',
      '1220',
      '1590',
      '2200',
    ]);
    // Everything Tably posts to by itself; the everyday expense categories are the business's to archive.
    expect(accounts.filter((a) => !a.isBuiltIn).map((a) => a.code)).toEqual([
      ...EXPENSE_CATEGORY_CODES,
    ]);

    const tips = accounts.find((a) => a.code === '2200')!;
    const renamed = await api('PATCH', `/accounts/${tips.id}`, owner, { name: 'Gratuities' });
    expect(renamed.statusCode).toBe(409);
    expect(renamed.json().error.code).toBe('ACCOUNT_LOCKED');
    // A report group is only a heading: allowed.
    expect(
      (await ok(await api('PATCH', `/accounts/${tips.id}`, owner, { reportGroup: 'Payroll' })))
        .reportGroup,
    ).toBe('Payroll');

    const sales = accounts.find((a) => a.code === '4000')!;
    expect(
      (await ok(await api('PATCH', `/accounts/${sales.id}`, owner, { name: 'Kitchen sales' })))
        .name,
    ).toBe('Kitchen sales');
    const archive = await api('PATCH', `/accounts/${sales.id}`, owner, { isActive: false });
    expect(archive.json().error.code).toBe('ACCOUNT_LOCKED');
  });

  it('adds, archives and restores accounts', async () => {
    const rent = await post(`/businesses/${biz}/accounts`, {
      code: '6560',
      name: 'Parking',
      type: 'expense',
      reportGroup: 'Occupancy',
    });
    expect(rent).toMatchObject({
      code: '6560',
      isSystem: false,
      isBuiltIn: false,
      balanceMinor: 0,
    });
    const again = await api('POST', `/businesses/${biz}/accounts`, owner, {
      code: '6560',
      name: 'Parking again',
      type: 'expense',
    });
    expect(again.json().error.code).toBe('CODE_TAKEN');
    const wrong = await api('POST', `/businesses/${biz}/accounts`, owner, {
      code: '1500',
      name: 'Not an asset',
      type: 'expense',
    });
    expect(wrong.statusCode).toBe(400);

    expect(
      (await ok(await api('PATCH', `/accounts/${rent.id}`, owner, { isActive: false }))).isActive,
    ).toBe(false);
    expect(
      (await ok(await api('PATCH', `/accounts/${rent.id}`, owner, { isActive: true }))).isActive,
    ).toBe(true);

    // A revenue account a menu category posts to cannot be archived; with sales, neither.
    const bar = await post(`/businesses/${biz}/accounts`, {
      code: '4100',
      name: 'Bar sales',
      type: 'revenue',
    });
    await ok(await api('PATCH', `/menu-categories/${food}`, owner, { revenueAccountId: bar.id }));
    const used = await api('PATCH', `/accounts/${bar.id}`, owner, { isActive: false });
    expect(used.json().error.code).toBe('ACCOUNT_IN_USE');
    await sell();
    await ok(await api('PATCH', `/menu-categories/${food}`, owner, { revenueAccountId: null }));
    const balance = await api('PATCH', `/accounts/${bar.id}`, owner, { isActive: false });
    expect(balance.json().error.code).toBe('ACCOUNT_HAS_BALANCE');
    expect((await byCode('4100')).balanceMinor).toBe(1_500);
  });
});

describe('journal, general ledger and trial balance', () => {
  it('shows a sale in each view, adding up to the books', async () => {
    const first = await sell();
    const second = await sell();
    const day = first.tradingDay;
    const range = `from=${day}&to=${day}`;

    const journal = await ok(await api('GET', `/businesses/${biz}/journal?${range}`, owner));
    expect(journal.total).toBe(2);
    const entry = journal.entries.find((e: { sourceId: string }) => e.sourceId === first.id);
    expect(entry).toMatchObject({ sourceType: 'order', totalMinor: first.totalMinor });
    expect(entry.ref).toBe(journalRef(entry.number));
    expect(entry.ref).toMatch(/^JE-\d{6}$/);

    const found = await ok(
      await api(
        'GET',
        `/businesses/${biz}/journal?${range}&q=${encodeURIComponent(entry.ref)}`,
        owner,
      ),
    );
    expect(found.entries.map((e: { id: string }) => e.id)).toEqual([entry.id]);
    const words = await ok(
      await api('GET', `/businesses/${biz}/journal?${range}&q=nothing%25like`, owner),
    );
    expect(words.total).toBe(0);

    const detail = await ok(await api('GET', `/journal-entries/${entry.id}`, owner));
    expect(detail.source).toMatchObject({ label: `Order #${first.orderNumber}`, refId: first.id });
    const debits = detail.lines.reduce(
      (s: number, l: { debitMinor: number }) => s + l.debitMinor,
      0,
    );
    const credits = detail.lines.reduce(
      (s: number, l: { creditMinor: number }) => s + l.creditMinor,
      0,
    );
    expect(debits).toBe(credits);
    expect(detail.lines.map((l: { code: string }) => l.code).sort()).toEqual([
      '1010',
      '2100',
      '4000',
    ]);

    const card = await byCode('1010');
    const gl = await ok(
      await api('GET', `/businesses/${biz}/general-ledger?accountId=${card.id}&${range}`, owner),
    );
    expect(gl).toMatchObject({
      openingMinor: 0,
      debitMinor: first.totalMinor + second.totalMinor,
      creditMinor: 0,
      closingMinor: first.totalMinor + second.totalMinor,
      debitLines: 2,
      omitted: 0,
    });
    // Newest first: the balance after the newest line is the closing balance.
    expect(gl.rows.map((r: { balanceMinor: number }) => r.balanceMinor)).toEqual([
      first.totalMinor + second.totalMinor,
      first.totalMinor,
    ]);
    // An export asks for every line; a shorter answer says how many it leaves out.
    const short = await ok(
      await api(
        'GET',
        `/businesses/${biz}/general-ledger?accountId=${card.id}&${range}&limit=1`,
        owner,
      ),
    );
    expect(short).toMatchObject({ omitted: 1, rows: [{ balanceMinor: gl.closingMinor }] });
    const later = await ok(
      await api(
        'GET',
        `/businesses/${biz}/general-ledger?accountId=${card.id}&from=2099-01-01&to=2099-01-31`,
        owner,
      ),
    );
    expect(later).toMatchObject({ openingMinor: gl.closingMinor, rows: [] });

    const tb = await ok(await api('GET', `/businesses/${biz}/trial-balance?asOf=${day}`, owner));
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebitMinor).toBe(first.totalMinor + second.totalMinor);
    expect(tb.rows.find((r: { code: string }) => r.code === '4000')).toMatchObject({
      debitMinor: 0,
      creditMinor: 3_000,
    });
    const before = await ok(
      await api('GET', `/businesses/${biz}/trial-balance?asOf=2000-01-01`, owner),
    );
    expect(before).toMatchObject({ rows: [], balanced: true });

    const other = await post('/locations', { businessId: biz, name: 'Second Site' });
    const elsewhere = await ok(
      await api('GET', `/businesses/${biz}/journal?${range}&locationId=${other.id}`, owner),
    );
    expect(elsewhere.total).toBe(0);
  });
});
