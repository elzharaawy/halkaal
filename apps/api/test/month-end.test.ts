import { schema } from '@tably/db/pg';
import { addDays, addMonths, monthDays, tradingDay } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let acct: Record<string, string>;
let today: string;
/** The month before this one: over everywhere, so it can be locked. */
let last: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const api = (method: 'GET' | 'POST', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>, status = 200) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
const get = (url: string, token = owner) => ok(api('GET', url, token));
const post = (url: string, body: unknown, status = 201, token = owner) =>
  ok(api('POST', url, token, body), status);

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

/** A manual entry under $500: posts at once. */
const entry = (entryDate: string, extra: object = {}) => ({
  entryDate,
  description: 'Supplies',
  locationId: loc,
  submit: true,
  lines: [
    { accountId: acct['6300'], debitMinor: 1_000, creditMinor: 0 },
    { accountId: acct['1100'], debitMinor: 0, creditMinor: 1_000 },
  ],
  ...extra,
});
const lock = (month = last) => post(`/businesses/${biz}/period-locks`, { month });
const monthEnd = (month = last) => get(`/businesses/${biz}/month-end?month=${month}`);
const check = (m: { checks: { key: string; ok: boolean; text: string }[] }, key: string) =>
  m.checks.find((c) => c.key === key);

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { accounts } = await get(`/businesses/${biz}/accounts`);
  acct = Object.fromEntries(accounts.map((a: { code: string; id: string }) => [a.code, a.id]));
  const { locations } = await get('/locations');
  const place = locations.find((l: { id: string }) => l.id === loc);
  today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
  last = addMonths(today.slice(0, 7), -1);
});

/** Opens a takeaway order (one pizza) as staff; `pay` pays it by card. */
async function openOrder() {
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 0 });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  const item = await post(`/businesses/${biz}/menu-items`, {
    categoryId: cat.id,
    taxCategoryId: tax.id,
    name: 'Margherita',
    basePriceMinor: 1_500,
  });
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  const staff = pin.json().accessToken as string;
  let order = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, 201, staff);
  order = await post(`/orders/${order.id}/lines`, { course: 1, menuItemId: item.id }, 201, staff);
  order = (await post(`/orders/${order.id}/send`, { version: order.version }, 200, staff)).order;
  return {
    id: order.id as string,
    pay: () =>
      post(
        `/orders/${order.id}/payments`,
        { method: 'card', amountMinor: order.totalMinor },
        201,
        staff,
      ),
  };
}

/** Move an order's trading day, as if it had been open since then. */
async function openedOn(orderId: string, day: string) {
  const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
  await db.update(schema.orders).set({ tradingDay: day }).where(eq(schema.orders.id, orderId));
  await pool.end();
}

describe('locking a month (invariant 6)', () => {
  it('refuses anything a person dates in it, and takes it again once unlocked', async () => {
    const { to } = monthDays(last);
    await post(`/businesses/${biz}/manual-entries`, entry(to));
    const l = await lock();
    expect(l).toMatchObject({ month: last, lockedByName: ORG_A.ownerName, unlocked: null });
    await fails(
      api('POST', `/businesses/${biz}/manual-entries`, owner, entry(to)),
      409,
      'PERIOD_LOCKED',
    );
    // An earlier month is locked with it; the first open day is not.
    await fails(
      api('POST', `/businesses/${biz}/manual-entries`, owner, entry(addDays(to, -200))),
      409,
      'PERIOD_LOCKED',
    );
    await post(`/businesses/${biz}/manual-entries`, entry(addDays(to, 1)));

    await fails(
      api('POST', `/businesses/${biz}/period-locks`, owner, { month: last }),
      409,
      'ALREADY_LOCKED',
    );
    const m = await monthEnd();
    expect(m).toMatchObject({ locked: true, lockedThrough: to, canUnlock: true, entries: 1 });
    const u = await post(`/period-locks/${l.id}/unlock`, { reason: 'Missing invoice' }, 200);
    expect(u.unlocked).toMatchObject({ byName: ORG_A.ownerName, reason: 'Missing invoice' });
    await post(`/businesses/${biz}/manual-entries`, entry(to));
    await fails(
      api('POST', `/period-locks/${l.id}/unlock`, owner, { reason: 'Again' }),
      409,
      'NOT_NEWEST',
    );
    // Locked again: both locks stay on record, newest first.
    await lock();
    const again = await monthEnd();
    expect(again.history.map((h: { unlocked: unknown }) => h.unlocked !== null)).toEqual([
      false,
      true,
    ]);
  });

  it('only a month that is over, and only the newest lock can be opened', async () => {
    await fails(
      api('POST', `/businesses/${biz}/period-locks`, owner, { month: today.slice(0, 7) }),
      409,
      'MONTH_NOT_OVER',
    );
    const older = await lock(addMonths(last, -1));
    await lock();
    await fails(
      api('POST', `/period-locks/${older.id}/unlock`, owner, { reason: 'x' }),
      409,
      'NOT_NEWEST',
    );
  });

  it('a sale of a locked day posts on the first open day and says which day it belongs to', async () => {
    const { to } = monthDays(last);
    const order = await openOrder();
    await openedOn(order.id, to);
    await lock();
    await order.pay();
    const m = await monthEnd();
    expect(m.entries).toBe(0);
    expect(m.late).toEqual([
      expect.objectContaining({
        belongsTo: to,
        postedOn: addDays(to, 1),
        amountMinor: 1_500,
        locationName: ORG_A.locationName,
        description: expect.stringContaining(`(late, for ${to})`),
      }),
    ]);
    // The month it landed in lists it too, and has it in its sales.
    const now = await monthEnd(
      last === addMonths(today.slice(0, 7), -1) ? today.slice(0, 7) : last,
    );
    expect(now.late).toHaveLength(1);
    expect(now.netSalesMinor).toBe(1_500);
  });

  it('a posting under way finishes before the month locks', async () => {
    const { to } = monthDays(last);
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let started = () => {};
    const inside = new Promise<void>((r) => (started = r));
    try {
      // Another connection has written an entry on the last day, but not committed it.
      const posting = db.transaction(async (tx) => {
        const [e] = await tx
          .insert(schema.journalEntries)
          .values({
            orgId: ORG_A.ids.org,
            businessId: biz,
            locationId: loc,
            entryDate: to,
            description: 'In flight',
          })
          .returning();
        await tx.insert(schema.journalLines).values([
          {
            orgId: ORG_A.ids.org,
            entryId: e!.id,
            lineNo: 1,
            accountId: acct['6300']!,
            debitMinor: 5,
          },
          {
            orgId: ORG_A.ids.org,
            entryId: e!.id,
            lineNo: 2,
            accountId: acct['1100']!,
            creditMinor: 5,
          },
        ]);
        started();
        await held;
      });
      await inside;
      let locked = false;
      const locking = lock().then(() => (locked = true));
      await new Promise((r) => setTimeout(r, 400));
      expect(locked).toBe(false);
      release();
      await posting;
      await locking;
      expect((await monthEnd()).entries).toBe(1);
    } finally {
      release();
      await pool.end();
    }
  });

  it('the database refuses it too, and a lock is never changed or deleted', async () => {
    const { to } = monthDays(last);
    const l = await lock();
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const ownerDb = createDb(process.env.DATABASE_OWNER_URL!);
    const t = schema.accountingPeriods;
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx.insert(schema.journalEntries).values({
            orgId: ORG_A.ids.org,
            businessId: biz,
            entryDate: to,
            description: 'Past the API',
          }),
        ),
        /locked up to/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx.update(t).set({ month: '2020-01' }).where(eq(t.id, l.id)),
        ),
        /only ever unlocked/,
      );
      await expectPgError(ownerDb.db.delete(t).where(eq(t.id, l.id)), /only ever unlocked/);
    } finally {
      await pool.end();
      await ownerDb.pool.end();
    }
  });

  it('needs finance:close, and the whole business', async () => {
    const member = async (email: string, locationId?: string) => {
      await post('/staff', {
        displayName: email,
        roleKey: 'bookkeeper',
        email,
        password: 'member-password-1',
        ...(locationId ? { locationId } : {}),
      });
      return loginAs(ctx.app, email, 'member-password-1');
    };
    const local = await member('local@alpha.test', loc);
    await fails(
      api('POST', `/businesses/${biz}/period-locks`, local, { month: last }),
      403,
      'OUT_OF_SCOPE',
    );
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    await db
      .update(schema.roles)
      .set({ permissions: sql`array_remove(${schema.roles.permissions}, 'finance:close')` })
      .where(eq(schema.roles.key, 'bookkeeper'));
    await pool.end();
    const reader = await member('reader@alpha.test');
    await get(`/businesses/${biz}/month-end?month=${last}`, reader);
    await fails(
      api('POST', `/businesses/${biz}/period-locks`, reader, { month: last }),
      403,
      'MISSING_PERMISSION',
    );
  });
});

describe('the checklist and the export', () => {
  it('warns about what is open and keeps the warnings with the lock', async () => {
    const { to } = monthDays(last);
    let m = await monthEnd();
    expect(m.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    // A draft waiting, dated in the month.
    await post(`/businesses/${biz}/manual-entries`, entry(to, { submit: false }));
    m = await monthEnd();
    expect(check(m, 'manual')).toMatchObject({ ok: false });
    expect(check(m, 'manual')!.text).toContain('1 manual entry not posted yet');
    expect(check(m, 'trial-balance')!.ok).toBe(true);
    const l = await lock();
    expect(l.warnings).toEqual([check(m, 'manual')!.text]);
  });

  it('exports every line of the month, balanced', async () => {
    const { from, to } = monthDays(last);
    await post(`/businesses/${biz}/manual-entries`, entry(from));
    await post(`/businesses/${biz}/manual-entries`, entry(to));
    await post(`/businesses/${biz}/manual-entries`, entry(addDays(to, 1)));
    const e = await get(`/businesses/${biz}/journal-export?month=${last}`);
    expect(e.lines).toHaveLength(4);
    expect(e.lines[0]).toMatchObject({
      ref: 'JE-000001',
      entryDate: from,
      code: '6300',
      accountName: 'Cleaning and supplies',
      locationName: ORG_A.locationName,
      debitMinor: 1_000,
    });
    const net = e.lines.reduce(
      (s: number, l: { debitMinor: number; creditMinor: number }) =>
        s + l.debitMinor - l.creditMinor,
      0,
    );
    expect(net).toBe(0);
  });
});
