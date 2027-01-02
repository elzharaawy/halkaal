import { readFileSync } from 'node:fs';
import { schema } from '@tably/db/pg';
import {
  addDays,
  addMonths,
  monthDays,
  newId,
  type AssetDetail,
  type AssetLine,
  type AssetRegister,
  type SupplierBill,
} from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { postEveryMonth, reconcileAssets } from '../src/finance/assets';
import { LedgerService } from '../src/ledger/ledger-service';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

/*
 * Fixed assets (docs/phase-9-plan.md §10). The register equals 1500 less 1590 on any day, an asset's month posts once
 * whatever runs twice, and what is in the books already is not booked again.
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const apiDb = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await apiDb.pool.end();
});

const { business: biz, location: loc, org } = ORG_A.ids;
const PASSWORD = 'member-password-1';
const REGISTER = `/businesses/${biz}/fixed-assets`;
/** Month `n` from the one the tests start in, and a day of it. */
const M0 = addMonths(new Date().toISOString().slice(0, 7), 0);
const m = (n: number) => addMonths(M0, n);
const d = (n: number, day: number) => `${m(n)}-${String(day).padStart(2, '0')}`;
const last = (n: number) => monthDays(m(n)).to;

let owner: string;
let byCode: Map<string, string>;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code, r.body).toBe(code);
  return r.json().error;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = <T = any>(url: string, body: unknown, token = owner) =>
  ok<T>(api('POST', url, token, body));
const get = <T>(url: string, token = owner) => ok<T>(api('GET', url, token));

/** Puts the clock on a day, at noon in the venue's part of the world, and signs in again: tokens last minutes. */
async function go(day: string) {
  vi.setSystemTime(new Date(`${day}T17:00:00Z`));
  owner = await loginAs(ctx.app, ORG_A.ownerEmail, ORG_A.ownerPassword);
}
const job = () => postEveryMonth(apiDb.db, new LedgerService(apiDb.db), { businessId: biz });

const acc = (code: string) => {
  const id = byCode.get(code);
  if (!id) throw new Error(`No account ${code}`);
  return id;
};
/** Debits less credits per account, only those that are not zero. */
async function books(upTo = '9999-12-31', businessId = biz): Promise<Record<string, number>> {
  const { rows } = await owners.db.execute<{ code: string; net: string }>(sql`
    select a.code, sum(l.debit_minor - l.credit_minor) as net from journal_lines l
      join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where e.business_id = ${businessId} and e.entry_date <= ${upTo}::date
    group by a.code having sum(l.debit_minor - l.credit_minor) <> 0 order by a.code`);
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.net)]));
}
const entryCount = async () =>
  Number(
    (await owners.db.execute<{ n: string }>(sql`select count(*) as n from journal_entries`))
      .rows[0]!.n,
  );
const register = (asOf?: string, more = '') =>
  get<AssetRegister>(`${REGISTER}?${asOf ? `asOf=${asOf}` : ''}${more}`);
const detail = (id: string) => get<AssetDetail>(`/fixed-assets/${id}`);

/** On each of these days the register is 1500 less 1590, with what is not in it yet beside it. */
async function agrees(...days: string[]) {
  for (const day of days) {
    const r = await register(day);
    const b = await books(day);
    expect(r.books, day).toMatchObject({
      costMinor: b['1500'] ?? 0,
      lostMinor: 0 - (b['1590'] ?? 0),
      matches: true,
    });
    expect(r.totals.costMinor + r.books!.notInRegisterMinor, day).toBe(b['1500'] ?? 0);
    expect(r.totals.lostMinor, day).toBe(0 - (b['1590'] ?? 0));
    expect(r.totals.leftMinor, day).toBe(r.totals.costMinor - r.totals.lostMinor);
  }
  const found = await withTenant(apiDb.db, org, (tx) => reconcileAssets(tx, biz));
  expect(found).toEqual([]);
}

const asset = (more: object = {}) => ({
  id: newId(),
  locationId: loc,
  name: 'Espresso machine',
  kind: 'equipment',
  note: '',
  how: 'bank',
  entryDate: d(0, 3),
  costMinor: 600_000,
  endValueMinor: 50_000,
  months: 60,
  firstMonth: m(0),
  ...more,
});
const add = async (more: object = {}, token = owner) =>
  (await post<{ id: string }>(REGISTER, asset(more), token)).id;
const sale = (more: object = {}) => ({
  id: newId(),
  kind: 'sold',
  entryDate: d(3, 10),
  paidMinor: 500_000,
  reason: 'Bought a bigger one',
  ...more,
});

/** `Dr debit, Cr credit`, typed by hand. */
const journal = (day: string, debit: string, credit: string, amountMinor: number) =>
  post(`/businesses/${biz}/manual-entries`, {
    entryDate: day,
    description: `${debit} from ${credit}`,
    locationId: loc,
    submit: true,
    lines: [
      { accountId: acc(debit), debitMinor: amountMinor, creditMinor: 0 },
      { accountId: acc(credit), debitMinor: 0, creditMinor: amountMinor },
    ],
  });
const lines = async (on: 'equipment' | 'expense', q = '') =>
  (await get<{ lines: AssetLine[] }>(`${REGISTER}/lines?on=${on}&q=${encodeURIComponent(q)}`))
    .lines;

let supplier: string;
async function bill(
  billDate: string,
  items: { description: string; code: string; amountMinor: number }[],
) {
  supplier ??= '';
  if (!supplier)
    supplier = (
      await post(`/businesses/${biz}/suppliers`, { name: 'Kitchen Depot', paymentTermsDays: 30 })
    ).id;
  return post<SupplierBill>(`/locations/${loc}/supplier-bills`, {
    id: newId(),
    supplierId: supplier,
    billDate,
    invoiceTotalMinor: items.reduce((n, i) => n + i.amountMinor, 0),
    lines: items.map((i) => ({
      description: i.description,
      accountId: acc(i.code),
      qtyMilli: 1_000,
      unitPriceMinor: i.amountMinor,
      taxRatePpm: 0,
    })),
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${d(0, 15)}T17:00:00Z`) });
  await resetDatabase();
  // These tests look months ahead, past the end of the trial.
  await owners.db
    .update(schema.subscriptions)
    .set({ trialEndsAt: new Date(`${d(24, 1)}T00:00:00Z`) });
  supplier = '';
  await go(d(0, 15));
  const chart = await get<{ accounts: { code: string; id: string }[] }>(
    `/businesses/${biz}/accounts`,
  );
  byCode = new Map(chart.accounts.map((a) => [a.code, a.id]));
});

// ─── The plan's examples ─────────────────────────────────────────────────────

describe('the examples of the plan', () => {
  it('an espresso machine: bought, three months of loss, sold; owning it cost what was paid less what came back', async () => {
    const id = await add();
    expect(await books()).toEqual({ '1100': -600_000, '1500': 600_000 });
    expect(await register()).toMatchObject({
      rows: [{ id, status: 'in_use', leftMinor: 600_000, monthsPosted: 0, nextLossMinor: 9_166 }],
      month: { month: m(0), lossMinor: 9_166, posted: false },
      waiting: [],
    });
    expect(await job()).toEqual({ posted: 0, failed: 0, errors: [] });

    await go(d(1, 1));
    expect(await job()).toMatchObject({ posted: 1, failed: 0 });
    await go(d(3, 10));
    expect(await job()).toMatchObject({ posted: 2, failed: 0 });
    expect(await books()).toEqual({
      '1100': -600_000,
      '1500': 600_000,
      '1590': -27_498,
      '6700': 27_498,
    });
    expect(await books(last(1))).toMatchObject({ '1590': -18_332 });
    expect(await register()).toMatchObject({
      totals: { costMinor: 600_000, lostMinor: 27_498, leftMinor: 572_502 },
    });
    await agrees(d(0, 3), last(0), d(1, 5), last(1), last(2), d(3, 10));

    // In the statements: what is left under assets, the loss under expenses, the purchase under investing.
    const sheet = await get<{ sections: { key: string; rows: { code: string }[] }[] }>(
      `/businesses/${biz}/balance-sheet?asOf=${d(3, 9)}`,
    );
    const assets = sheet.sections.find((s) => s.key === 'assets')!.rows;
    expect(assets.map((r) => r.code)).toEqual(expect.arrayContaining(['1500', '1590']));

    const form = sale();
    await post(`/fixed-assets/${id}/disposals`, form);
    expect(await books()).toEqual({ '1100': -100_000, '6700': 27_498, '6710': 72_502 });
    expect(await detail(id)).toMatchObject({
      asset: { status: 'sold', leftMinor: 0, closedOn: d(3, 10) },
      disposal: { paidMinor: 500_000, resultMinor: -72_502, byName: ORG_A.ownerName },
    });
    const flow = await get<{
      sections: { key: string; totalMinor: number }[];
      matches: boolean;
    }>(`/businesses/${biz}/cash-flow?from=${d(0, 1)}&to=${d(3, 10)}`);
    expect(flow.sections.find((s) => s.key === 'investing')!.totalMinor).toBe(-100_000);
    expect(flow.matches).toBe(true);

    // The month it was sold in posts nothing, nor any after it.
    await go(d(5, 2));
    expect(await job()).toMatchObject({ posted: 0, failed: 0 });
    await agrees(last(2), d(3, 9), d(3, 10), d(5, 1));
    expect((await register(d(3, 9))).rows).toHaveLength(1);
    expect(await register()).toMatchObject({ rows: [], closed: [{ id, status: 'sold' }] });
  });

  it('an oven booked as a repair: it moves with its own day, and the months that ended post at once', async () => {
    await journal(d(0, 10), '6520', '1100', 400_000);
    await go(d(3, 2));
    const [line] = await lines('expense', '4,000');
    expect(line).toMatchObject({ day: d(0, 10), account: { code: '6520' }, leftMinor: 400_000 });
    const id = await add({
      name: 'Pizza oven',
      how: 'expense',
      lineId: line!.lineId,
      entryDate: line!.day,
      costMinor: 400_000,
      endValueMinor: 0,
      months: 40,
    });
    expect(await books()).toEqual({
      '1100': -400_000,
      '1500': 400_000,
      '1590': -30_000,
      '6700': 30_000,
    });
    // Each month on its own last day, so the months' profit is right too.
    expect(await books(last(0))).toMatchObject({ '6700': 10_000 });
    expect(await books(last(1))).toMatchObject({ '6700': 20_000 });
    const { entries } = await detail(id);
    expect(entries.map((e) => [e.day, e.amountMinor, e.leftMinor])).toEqual([
      [d(0, 10), 400_000, 400_000],
      [last(0), -10_000, 390_000],
      [last(1), -10_000, 380_000],
      [last(2), -10_000, 370_000],
    ]);
    expect(await lines('expense')).toEqual([]);
    await agrees(d(0, 9), d(0, 10), last(0), last(1), d(3, 2));
  });

  it('owned before Tably, and one that keeps its value', async () => {
    await add({
      how: 'owned',
      costMinor: 300_000,
      lostBeforeMinor: 120_000,
      endValueMinor: 0,
      months: 18,
    });
    const art = await add({
      name: 'Painting',
      kind: 'other',
      how: 'owned',
      costMinor: 90_000,
      endValueMinor: 0,
      months: 0,
      notBooked: true,
    });
    expect(await books()).toEqual({ '1500': 390_000, '1590': -120_000, '3900': -270_000 });
    await go(d(2, 1));
    await job();
    expect(await books()).toMatchObject({ '1590': -140_000, '6700': 20_000 });
    expect((await detail(art)).asset).toMatchObject({ leftMinor: 90_000, nextLossMinor: 0 });
    await agrees(d(0, 3), last(1));
  });

  it('the last month takes the cents left over, then nothing posts any more', async () => {
    const id = await add({ costMinor: 10_000, endValueMinor: 0, months: 3 });
    await go(d(6, 1));
    await job();
    const { entries, asset: a } = await detail(id);
    expect(entries.map((e) => e.amountMinor)).toEqual([10_000, -3_333, -3_333, -3_334]);
    expect(a).toMatchObject({ leftMinor: 0, monthsPosted: 3, nextLossMinor: 0, status: 'in_use' });
    expect(await job()).toMatchObject({ posted: 0 });
    // Nothing of it is left, but it is still owned: scrapping it takes it off both accounts.
    await post(
      `/fixed-assets/${id}/disposals`,
      sale({ kind: 'scrapped', paidMinor: 0, entryDate: d(6, 1) }),
    );
    expect(await books()).toEqual({ '1100': -10_000, '6700': 10_000 });
    await agrees(last(1), last(5), d(6, 1));
  });
});

// ─── A month once ────────────────────────────────────────────────────────────

describe('a month of an asset posts once', () => {
  it('whatever runs twice, at the same moment, or missed a month', async () => {
    await add();
    await add({ name: 'Fridge', costMinor: 120_000, endValueMinor: 0, months: 12 });
    await go(d(1, 1));
    const runs = await Promise.all([job(), job(), job()]);
    expect(runs.reduce((n, r) => n + r.posted, 0)).toBe(1);
    expect(runs.every((r) => r.failed === 0)).toBe(true);
    await job();
    // One entry for the venue, with both.
    const entries = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, 'depreciation'));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ entryDate: last(0), locationId: loc, lateOf: null });
    expect(await books()).toMatchObject({ '6700': 9_166 + 10_000 });
    // The job was off for two months: each is made up on its own day.
    await go(d(3, 1));
    expect(await job()).toMatchObject({ posted: 2 });
    expect(await books(last(1))).toMatchObject({ '6700': 2 * 19_166 });
    expect(await books(last(2))).toMatchObject({ '6700': 3 * 19_166 });
    await agrees(last(0), last(1), last(2));
  });

  it('posts on the last day of the month, not before', async () => {
    await add();
    await go(addDays(last(0), -1));
    expect(await job()).toMatchObject({ posted: 0 });
    await go(last(0));
    expect(await job()).toMatchObject({ posted: 1 });
  });

  it('the database refuses a second one, one out of turn, and a run its assets do not add up to', async () => {
    const id = await add();
    await go(d(1, 1));
    await job();
    const base = { orgId: org, businessId: biz };
    const run = (month: string, totalMinor: number) =>
      owners.db
        .insert(schema.depreciationRuns)
        .values({ ...base, locationId: loc, month, entryDate: `${month}-28`, totalMinor })
        .returning();
    const [first] = await owners.db.select().from(schema.depreciationRuns);
    await expectPgError(
      owners.db
        .insert(schema.assetDepreciation)
        .values({ ...base, assetId: id, runId: first!.id, month: m(0), n: 1, amountMinor: 1 }),
      /follow each other/,
    );
    await expectPgError(
      owners.db
        .insert(schema.assetDepreciation)
        .values({ ...base, assetId: id, runId: first!.id, month: m(2), n: 3, amountMinor: 1 }),
      /follow each other/,
    );
    await expectPgError(run(m(1), 500), /for the assets/);
    await expectPgError(
      owners.db.execute(sql`update asset_depreciation set amount_minor = 1`),
      /.+/,
    );
    await expectPgError(owners.db.execute(sql`delete from fixed_assets`), /never deleted/);
    await expectPgError(
      owners.db.execute(sql`update fixed_assets set cost_minor = 1`),
      /never changes/,
    );
  });

  it('never touches a locked month: it posts on the first open day, marked late', async () => {
    await journal(d(0, 10), '1500', '1100', 120_000);
    await go(d(1, 5));
    await post(`/businesses/${biz}/period-locks`, { month: m(0) });
    const was = await books(last(0));
    const [line] = await lines('equipment');
    const id = await add({
      how: 'booked',
      lineId: line!.lineId,
      entryDate: null,
      costMinor: 120_000,
      endValueMinor: 0,
      months: 12,
    });
    expect(await books(last(0))).toEqual(was);
    expect(await books()).toEqual({
      '1100': -120_000,
      '1500': 120_000,
      '1590': -10_000,
      '6700': 10_000,
    });
    expect((await detail(id)).entries).toMatchObject([
      { day: d(0, 10) },
      { day: d(1, 1), lateOf: last(0) },
    ]);
    await agrees(last(0), d(1, 1), d(1, 5));
    // What a person dates in it is refused, and leaves nothing behind.
    await fails(api('POST', REGISTER, owner, asset({ entryDate: d(0, 20) })), 409, 'PERIOD_LOCKED');
    expect((await register()).rows).toHaveLength(1);
  });
});

// ─── Not booked twice ────────────────────────────────────────────────────────

describe('nothing is booked twice', () => {
  it('a supplier bill with an equipment line posts once; registering it posts nothing', async () => {
    const accounts = (
      await get<{ accounts: { code: string; equipment?: boolean }[] }>(
        `/locations/${loc}/bill-accounts`,
      )
    ).accounts;
    expect(accounts.filter((a) => a.equipment).map((a) => a.code)).toEqual(['1500']);
    expect(accounts.map((a) => a.code)).not.toContain('1590');
    expect(accounts.map((a) => a.code)).not.toContain('6700');
    const b = await bill(d(0, 5), [
      { description: 'Two fridges', code: '1500', amountMinor: 250_000 },
      { description: 'Delivery', code: '6550', amountMinor: 5_000 },
    ]);
    expect(await books()).toEqual({ '1500': 250_000, '2300': -255_000, '6550': 5_000 });
    const r = await register();
    expect(r.waiting).toMatchObject([
      { billId: b.id, source: 'supplier_bill', amountMinor: 250_000, leftMinor: 250_000 },
    ]);
    expect(r.books).toMatchObject({ notInRegisterMinor: 250_000, matches: true });
    const lineId = r.waiting[0]!.lineId;
    const n = await entryCount();
    const from = { how: 'booked', lineId, entryDate: null, endValueMinor: 0, months: 50 };
    const first = await add({ ...from, name: 'Fridge 1', costMinor: 125_000 });
    expect((await register()).waiting).toMatchObject([{ leftMinor: 125_000 }]);
    // Two at the same moment for what is left: one gets it.
    const both = await Promise.all(
      [2, 3].map((i) =>
        api('POST', REGISTER, owner, asset({ ...from, name: `Fridge ${i}`, costMinor: 125_000 })),
      ),
    );
    expect(both.map((x) => x.statusCode).sort()).toEqual([201, 409]);
    await fails(
      api('POST', REGISTER, owner, asset({ ...from, costMinor: 1 })),
      409,
      'ALREADY_REGISTERED',
    );
    expect(await entryCount()).toBe(n);
    expect(await register()).toMatchObject({
      waiting: [],
      totals: { costMinor: 250_000 },
      books: { notInRegisterMinor: 0, matches: true },
    });
    expect((await detail(first)).line).toMatchObject({ billId: b.id });
    await agrees(d(0, 4), d(0, 5), d(0, 15));
  });

  it('the same form sent twice, also at once, adds one asset; another under its id is refused', async () => {
    const form = asset();
    const sent = await Promise.all([1, 2].map(() => api('POST', REGISTER, owner, form)));
    expect(sent.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    await fails(api('POST', REGISTER, owner, { ...form, costMinor: 599_999 }), 409, 'ASSET_EXISTS');
    expect(await books()).toEqual({ '1100': -600_000, '1500': 600_000 });
    const other = await loginAs(ctx.app, ORG_B.ownerEmail, ORG_B.ownerPassword);
    const theirs = await api('POST', `/businesses/${ORG_B.ids.business}/fixed-assets`, other, {
      ...form,
      locationId: ORG_B.ids.location,
    });
    expect(theirs.statusCode).toBeGreaterThanOrEqual(400);
    expect(theirs.body).not.toContain('Espresso');
  });

  it('asks first when the same amount is in the books near that day', async () => {
    await bill(d(0, 5), [{ description: 'Mixer', code: '1500', amountMinor: 80_000 }]);
    await journal(d(0, 6), '6520', '1100', 80_000);
    const form = asset({ costMinor: 80_000, endValueMinor: 0, entryDate: d(0, 12) });
    const n = await entryCount();
    const e = await fails(api('POST', REGISTER, owner, form), 409, 'MAYBE_BOOKED');
    expect(e.details.lines.map((l: AssetLine) => l.account.code).sort()).toEqual(['1500', '6520']);
    expect(await entryCount()).toBe(n);
    expect((await register()).rows).toEqual([]);
    await fails(api('POST', REGISTER, owner, { ...form, how: 'owned' }), 409, 'MAYBE_BOOKED');
    // A person looked at them: it is another one.
    await post(REGISTER, { ...form, notBooked: true });
    // An asset that cost the same is asked about too, one that cost something else is not.
    const again = await fails(
      api('POST', REGISTER, owner, asset({ costMinor: 80_000, endValueMinor: 0 })),
      409,
      'MAYBE_BOOKED',
    );
    expect(again.details.assets).toMatchObject([{ name: 'Espresso machine' }]);
    await add({ costMinor: 80_001, endValueMinor: 0 });
    await agrees(d(0, 15));
  });

  it('a credit note, Change, Delete and undoing an expense are refused while an asset stands on it', async () => {
    const b = await bill(d(0, 5), [{ description: 'Oven', code: '1500', amountMinor: 100_000 }]);
    const billLineId = (await get<{ bill: SupplierBill }>(`/supplier-bills/${b.id}`)).bill.lines[0]!
      .id;
    const credit = (amountMinor: number) =>
      api('POST', `/supplier-bills/${b.id}/credits`, owner, {
        id: newId(),
        billLineId,
        amountMinor,
        reason: 'Scratched',
      });
    await ok(credit(10_000));
    expect((await register()).waiting).toMatchObject([{ amountMinor: 100_000, leftMinor: 90_000 }]);
    const lineId = (await register()).waiting[0]!.lineId;
    const from = { how: 'booked', entryDate: null, endValueMinor: 0, months: 10 };
    await fails(
      api('POST', REGISTER, owner, asset({ ...from, lineId, costMinor: 100_000 })),
      409,
      'ALREADY_REGISTERED',
    );
    const oven = await add({ ...from, lineId, name: 'Oven', costMinor: 85_000 });
    await ok(credit(5_000));
    const said = await fails(credit(1), 409, 'ASSET_REGISTERED');
    expect(said.message).toContain('Oven');

    const typed = await journal(d(0, 6), '1500', '2300', 70_000);
    const manual = (await lines('equipment', 'from 2300'))[0]!;
    await add({ ...from, lineId: manual.lineId, name: 'Loaned grill', costMinor: 70_000 });
    for (const what of ['change', 'delete'])
      await fails(
        api('POST', `/journal-entries/${manual.entryId}/${what}`, owner, {
          reason: 'Wrong',
          ...(what === 'change'
            ? {
                entry: {
                  entryDate: d(0, 6),
                  description: 'x',
                  locationId: loc,
                  lines: [
                    { accountId: acc('1500'), debitMinor: 1, creditMinor: 0 },
                    { accountId: acc('1100'), debitMinor: 0, creditMinor: 1 },
                  ],
                },
              }
            : {}),
        }),
        409,
        'ASSET_REGISTERED',
      );
    expect(typed).toBeTruthy();

    const spent = await post(`/businesses/${biz}/expenses`, {
      id: newId(),
      locationId: loc,
      accountId: acc('6520'),
      paidOn: d(0, 7),
      amountMinor: 40_000,
      paidFrom: 'bank',
      note: 'Fixer',
    });
    const expense = (await lines('expense', 'Fixer'))[0]!;
    const till = await add({
      ...from,
      how: 'expense',
      lineId: expense.lineId,
      entryDate: d(0, 7),
      name: 'Till',
      costMinor: 40_000,
    });
    const undo = () =>
      api('POST', `/expenses/${spent.id}/undo`, owner, { reason: 'Entered twice' });
    await fails(undo(), 409, 'ASSET_REGISTERED');
    await agrees(d(0, 5), d(0, 6), d(0, 15));

    // Undone first, it is free again.
    await post(`/fixed-assets/${till}/undo`, { reason: 'It was a repair after all' });
    await ok(undo());
    await post(`/fixed-assets/${oven}/undo`, { reason: 'Sent back' });
    await ok(credit(85_000));
    await agrees(d(0, 5), d(0, 7), d(0, 15));
  });

  it('only a line that is still in the books, and its own account', async () => {
    await journal(d(0, 5), '1500', '1100', 50_000);
    await journal(d(0, 5), '6520', '1100', 50_000);
    const [equipment] = await lines('equipment');
    const [repair] = await lines('expense');
    const wrong = (more: object) =>
      api('POST', REGISTER, owner, asset({ costMinor: 50_000, endValueMinor: 0, ...more }));
    await fails(
      wrong({ how: 'booked', lineId: repair!.lineId, entryDate: null }),
      400,
      'NOT_IN_THE_BOOKS',
    );
    await fails(wrong({ how: 'expense', lineId: equipment!.lineId }), 400, 'NOT_IN_THE_BOOKS');
    await fails(
      wrong({ how: 'booked', lineId: newId(), entryDate: null }),
      400,
      'NOT_IN_THE_BOOKS',
    );
    // The other side of the entry is no purchase.
    const [other] = await owners.db
      .select({ id: schema.journalLines.id })
      .from(schema.journalLines)
      .where(eq(schema.journalLines.accountId, acc('1100')));
    await fails(
      wrong({ how: 'booked', lineId: other!.id, entryDate: null }),
      400,
      'NOT_IN_THE_BOOKS',
    );
    await post(`/journal-entries/${equipment!.entryId}/delete`, { reason: 'Mistake' });
    await fails(
      wrong({ how: 'booked', lineId: equipment!.lineId, entryDate: null }),
      400,
      'NOT_IN_THE_BOOKS',
    );
    expect(await register()).toMatchObject({ waiting: [], books: { notInRegisterMinor: 0 } });
    await fails(
      wrong({ how: 'expense', lineId: repair!.lineId, entryDate: d(0, 4) }),
      400,
      'BAD_DATE',
    );
    await fails(wrong({ entryDate: d(0, 16), notBooked: true }), 400, 'BAD_DATE');
    await fails(wrong({ firstMonth: m(-1), notBooked: true }), 400, 'BAD_MONTH');
  });
});

// ─── Sold, scrapped, undone ──────────────────────────────────────────────────

describe('sold, scrapped and undone', () => {
  const books3 = async () => {
    const id = await add();
    await go(d(3, 10));
    await job();
    return id;
  };

  it('a gain, and scrapped', async () => {
    const id = await books3();
    await post(`/fixed-assets/${id}/disposals`, sale({ paidMinor: 580_000 }));
    expect(await books()).toEqual({ '1100': -20_000, '6700': 27_498, '6710': -7_498 });
    const other = await add({ entryDate: d(3, 1), firstMonth: m(3), notBooked: true });
    await fails(
      api('POST', `/fixed-assets/${other}/disposals`, owner, sale({ kind: 'scrapped' })),
      400,
      'VALIDATION_ERROR',
    );
    await post(`/fixed-assets/${other}/disposals`, sale({ kind: 'scrapped', paidMinor: 0 }));
    expect(await books()).toEqual({ '1100': -620_000, '6700': 27_498, '6710': 592_502 });
    await agrees(d(3, 9), d(3, 10));
  });

  it('posts the months before it first when the job has not come by', async () => {
    const id = await add();
    await go(d(3, 10));
    await post(`/fixed-assets/${id}/disposals`, sale());
    expect(await books()).toEqual({ '1100': -100_000, '6700': 27_498, '6710': 72_502 });
    await agrees(last(1), d(3, 10));
  });

  it('once, not too early, not in the future; undone once, and its months are made up', async () => {
    const id = await books3();
    const url = `/fixed-assets/${id}/disposals`;
    await fails(api('POST', url, owner, sale({ entryDate: d(2, 20) })), 409, 'BEFORE_LAST_ENTRY');
    await fails(api('POST', url, owner, sale({ entryDate: d(3, 11) })), 400, 'BAD_DATE');
    const form = sale();
    const both = await Promise.all([1, 2].map(() => api('POST', url, owner, form)));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    await fails(api('POST', url, owner, { ...form, paidMinor: 1 }), 409, 'DISPOSAL_EXISTS');
    await fails(api('POST', url, owner, sale()), 409, 'ALREADY_SOLD');
    await fails(
      api('POST', `/fixed-assets/${id}/undo`, owner, { reason: 'x' }),
      409,
      'ALREADY_SOLD',
    );
    expect(await books()).toEqual({ '1100': -100_000, '6700': 27_498, '6710': 72_502 });

    await go(d(5, 4));
    const undo = `/asset-disposals/${form.id}/undo`;
    await fails(api('POST', undo, owner, { reason: '' }), 400, 'VALIDATION_ERROR');
    await fails(
      api('POST', undo, owner, { reason: 'x', entryDate: d(3, 9) }),
      409,
      'BEFORE_LAST_ENTRY',
    );
    const twice = await Promise.all(
      [1, 2].map(() => api('POST', undo, owner, { reason: 'The buyer gave it back' })),
    );
    expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    // Months 3 and 4 of the calendar have ended meanwhile: on the books again since today, so they post today.
    expect(await books()).toEqual({
      '1100': -600_000,
      '1500': 600_000,
      '1590': -45_830,
      '6700': 45_830,
    });
    expect((await detail(id)).asset).toMatchObject({ status: 'in_use', monthsPosted: 5 });
    await agrees(d(3, 9), d(3, 10), d(4, 1), d(5, 4));
    // And it can be sold again.
    await post(url, sale({ entryDate: d(5, 4), paidMinor: 0 }));
    expect(await books()).toEqual({ '1100': -600_000, '6700': 45_830, '6710': 554_170 });
    await agrees(d(3, 9), d(3, 10), d(4, 1), d(5, 4));
  });

  it('an asset undone: every account is back to what it was, and the line is free again', async () => {
    await journal(d(0, 2), '6520', '1100', 90_000);
    const was = await books();
    const [line] = await lines('expense');
    await go(d(2, 5));
    const moved = await add({
      how: 'expense',
      lineId: line!.lineId,
      entryDate: d(0, 2),
      costMinor: 90_000,
      endValueMinor: 0,
      months: 9,
    });
    const owned = await add({
      name: 'Old bar',
      how: 'owned',
      costMinor: 50_000,
      lostBeforeMinor: 10_000,
      endValueMinor: 0,
      months: 40,
    });
    const paid = await add({ name: 'Van', kind: 'vehicle', costMinor: 70_000, endValueMinor: 0 });
    for (const id of [moved, owned, paid]) {
      await post(`/fixed-assets/${id}/undo`, { reason: 'Entered by mistake' });
      await fails(
        api('POST', `/fixed-assets/${id}/undo`, owner, { reason: 'x' }),
        409,
        'ALREADY_UNDONE',
      );
    }
    expect(await books()).toEqual(was);
    expect(await register()).toMatchObject({
      rows: [],
      totals: { costMinor: 0, lostMinor: 0 },
    });
    expect((await register()).closed.map((r) => r.status)).toEqual(['undone', 'undone', 'undone']);
    expect(await detail(moved)).toMatchObject({
      undone: { byName: ORG_A.ownerName, reason: 'Entered by mistake', on: d(2, 5) },
      asset: { leftMinor: 0 },
    });
    await agrees(d(0, 2), last(0), last(1), d(2, 5));
    expect(await lines('expense')).toMatchObject([{ lineId: line!.lineId, leftMinor: 90_000 }]);
    await fails(
      api('PATCH', `/fixed-assets/${moved}`, owner, { name: 'New name' }),
      409,
      'ALREADY_UNDONE',
    );
    // Nothing more posts for them.
    await go(d(4, 1));
    expect(await job()).toMatchObject({ posted: 0, failed: 0 });
  });

  it('its words can change, each change kept; its money cannot', async () => {
    const id = await add();
    const n = await entryCount();
    await ok(
      api('PATCH', `/fixed-assets/${id}`, owner, {
        name: 'Espresso machine (bar)',
        kind: 'furniture',
        costMinor: 1,
        months: 1,
      }),
    );
    const a = await detail(id);
    expect(a.asset).toMatchObject({
      name: 'Espresso machine (bar)',
      kind: 'furniture',
      boughtMinor: 600_000,
      months: 60,
    });
    expect(a.history.map((h) => h.what)).toEqual(
      expect.arrayContaining([
        'Name: Espresso machine → Espresso machine (bar)',
        'Kind: Equipment → Furniture',
        'Added: paid from the bank',
      ]),
    );
    expect(a.history.every((h) => h.byName === ORG_A.ownerName)).toBe(true);
    expect(await entryCount()).toBe(n);
  });
});

// ─── The books ───────────────────────────────────────────────────────────────

describe('against the books', () => {
  it('entries typed by hand on 1500 are a figure of their own; nobody types on 1590', async () => {
    await add();
    await journal(d(0, 8), '1500', '1100', 33_000);
    await journal(d(0, 9), '1100', '1500', 3_000);
    expect(await register()).toMatchObject({
      books: { costMinor: 630_000, notInRegisterMinor: 30_000, matches: true },
      waiting: [{ leftMinor: 33_000 }],
    });
    await agrees(d(0, 3), d(0, 8), d(0, 9));
    await fails(
      api('POST', `/businesses/${biz}/manual-entries`, owner, {
        entryDate: d(0, 9),
        description: 'x',
        locationId: null,
        submit: true,
        lines: [
          { accountId: acc('6700'), debitMinor: 1, creditMinor: 0 },
          { accountId: acc('1590'), debitMinor: 0, creditMinor: 1 },
        ],
      }),
      400,
      'SYSTEM_ACCOUNT',
    );
    // Nor can a balance be moved off 1500: assets stand on it.
    const { accounts, asOf } = await get<{ accounts: { code: string }[]; asOf: string }>(
      `/businesses/${biz}/transfer-balances`,
    );
    expect(accounts.map((a) => a.code)).not.toContain('1500');
    await fails(
      api('POST', `/businesses/${biz}/transfers`, owner, {
        id: newId(),
        entryDate: asOf,
        locationId: null,
        from: [{ accountId: acc('1500'), balanceMinor: 630_000, amountMinor: 1 }],
        to: { accountId: acc('1100'), balanceMinor: -630_000 },
        reason: 'x',
      }),
      400,
      'NOT_TRANSFERABLE',
    );
  });

  it('the hourly check finds a register that does not fit', async () => {
    const id = await add();
    await go(d(1, 1));
    await job();
    await owners.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`update fixed_assets set cost_minor = cost_minor - 100 where id = ${id}`);
    });
    expect(await withTenant(apiDb.db, org, (tx) => reconcileAssets(tx, biz))).toMatchObject([
      { what: 'fixed_assets_vs_ledger' },
    ]);
    expect((await register()).books!.matches).toBe(false);
  });

  it('per venue: only its own, and no comparison with the accounts, which have no venue', async () => {
    const quay = await post('/locations', {
      businessId: biz,
      name: 'Quay',
      timezone: 'America/New_York',
    });
    await add();
    await add({
      locationId: quay.id,
      name: 'Grill',
      costMinor: 60_000,
      endValueMinor: 0,
      months: 6,
    });
    await go(d(1, 1));
    expect(await job()).toMatchObject({ posted: 2 });
    const r = await register(undefined, `&locationId=${quay.id}`);
    expect(r).toMatchObject({ rows: [{ name: 'Grill', leftMinor: 50_000 }], books: null });
    const entries = await owners.db
      .select({ at: schema.journalEntries.locationId })
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, 'depreciation'));
    expect(entries.map((e) => e.at).sort()).toEqual([loc, quay.id].sort());
    await agrees(last(0), d(1, 1));
  });

  it('the journal says what each entry is and links to the asset', async () => {
    const id = await add();
    await go(d(3, 10));
    await job();
    const form = sale();
    await post(`/fixed-assets/${id}/disposals`, form);
    const { entries } = await get<{
      entries: { id: string; sourceType: string; description: string }[];
    }>(`/businesses/${biz}/journal?from=${d(0, 1)}&to=${d(3, 10)}`);
    const of = async (type: string) =>
      get<{ source: { label: string; refId: string | null } }>(
        `/journal-entries/${entries.find((e) => e.sourceType === type)!.id}`,
      );
    expect((await of('fixed_asset')).source.label).toContain('Espresso machine');
    expect((await of('asset_disposal')).source.label).toContain('Espresso machine');
    expect((await of('depreciation')).source.label).toMatch(/epreciation/);
  });
});

// ─── The migration ───────────────────────────────────────────────────────────

describe('a business that had such accounts already', () => {
  const statements = readFileSync(
    new URL('../../../packages/db/migrations/pg/0163_fixed_assets_rules.sql', import.meta.url),
    'utf8',
  ).split('--> statement-breakpoint');
  const accountsPart = statements.find((q) => q.includes("SET purpose = 'asset_cost'"))!;

  /** The chart as it was before, with the business's own accounts, then the migration's part twice. */
  async function migrate(own: [code: string, name: string, type: string][]) {
    await owners.db.execute(
      sql`delete from accounts where business_id = ${biz} and purpose is not null`,
    );
    for (const [code, name, type] of own)
      await owners.db.insert(schema.accounts).values({
        orgId: org,
        businessId: biz,
        code,
        name,
        type: type as 'asset',
        currency: 'USD',
      });
    const chart = await get<{ accounts: { code: string; id: string }[] }>(
      `/businesses/${biz}/accounts`,
    );
    byCode = new Map(chart.accounts.map((a) => [a.code, a.id]));
    if (own.length > 0) await journal(d(0, 5), own[0]![0], '1100', 44_000);
    const before = [await books(), await entryCount()];
    for (let i = 0; i < 2; i++) await owners.db.execute(sql.raw(accountsPart));
    expect([await books(), await entryCount()]).toEqual(before);
    const rows = await owners.db
      .select()
      .from(schema.accounts)
      .where(and(eq(schema.accounts.businessId, biz), sql`${schema.accounts.purpose} is not null`));
    return Object.fromEntries(rows.map((r) => [r.purpose, r.code]));
  }

  it('gets the four, once', async () => {
    expect(await migrate([])).toEqual({
      asset_cost: '1500',
      asset_lost: '1590',
      asset_expense: '6700',
      asset_result: '6710',
    });
  });

  it('keeps its own 1500 when it is equipment: what is on it can be registered', async () => {
    expect(await migrate([['1500', 'Kitchen equipment', 'asset']])).toMatchObject({
      asset_cost: '1500',
    });
    expect(await register()).toMatchObject({
      accounts: { cost: { code: '1500', name: 'Kitchen equipment' } },
      waiting: [{ leftMinor: 44_000 }],
      books: { costMinor: 44_000, notInRegisterMinor: 44_000, matches: true },
    });
  });

  it('gets the next free number where one is taken, and posts to those', async () => {
    expect(
      await migrate([
        ['1500', 'Deposit on the lease', 'asset'],
        ['1590', 'Loan to a friend', 'asset'],
        ['6700', 'Travel', 'expense'],
      ]),
    ).toEqual({
      asset_cost: '1501',
      asset_lost: '1591',
      asset_expense: '6701',
      asset_result: '6710',
    });
    await add();
    await go(d(1, 1));
    await job();
    expect(await books()).toEqual({
      '1100': -644_000,
      '1500': 44_000,
      '1501': 600_000,
      '1591': -9_166,
      '6701': 9_166,
    });
    expect(await register()).toMatchObject({ books: { costMinor: 600_000, matches: true } });
    // Its own accounts stay its own.
    await journal(d(1, 1), '6700', '1590', 100);
  });

  it('what Tably posts to stays: not archived, and 1590 not renamed', async () => {
    await fails(
      api('PATCH', `/accounts/${acc('1500')}`, owner, { isActive: false }),
      409,
      'ACCOUNT_LOCKED',
    );
    await fails(
      api('PATCH', `/accounts/${acc('6700')}`, owner, { isActive: false }),
      409,
      'ACCOUNT_LOCKED',
    );
    await fails(
      api('PATCH', `/accounts/${acc('1590')}`, owner, { name: 'Mine' }),
      409,
      'ACCOUNT_LOCKED',
    );
    await ok(api('PATCH', `/accounts/${acc('1500')}`, owner, { name: 'Machines' }));
  });
});

// ─── Who may ─────────────────────────────────────────────────────────────────

describe('permissions', () => {
  it('owner and bookkeeper for the whole business; nobody else, and nobody of another organisation', async () => {
    const id = await add();
    const disposal = newId();
    const calls = (token: string, of = biz) => [
      api('GET', `/businesses/${of}/fixed-assets`, token),
      api('GET', `/fixed-assets/${id}`, token),
      api('GET', `/businesses/${of}/fixed-assets/lines?on=equipment`, token),
      api('POST', `/businesses/${of}/fixed-assets`, token, asset({ notBooked: true })),
      api('PATCH', `/fixed-assets/${id}`, token, { name: 'Mine' }),
      api('POST', `/fixed-assets/${id}/undo`, token, { reason: 'x' }),
      api('POST', `/fixed-assets/${id}/disposals`, token, sale({ entryDate: d(0, 15) })),
      api('POST', `/asset-disposals/${disposal}/undo`, token, { reason: 'x' }),
    ];
    const person = async (name: string, roleKey: string, locationId: string | null) => {
      const email = `${name}@alpha.test`;
      await post('/staff', { displayName: name, roleKey, email, password: PASSWORD, locationId });
      return loginAs(ctx.app, email, PASSWORD);
    };
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    });
    for (const token of [
      await person('mia', 'manager', null),
      await person('ivy', 'manager', loc),
      await person('pia', 'payroll_admin', null),
      pin.json().accessToken as string,
    ])
      for (const r of await Promise.all(calls(token))) expect(r.statusCode, r.body).toBe(403);
    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail, ORG_B.ownerPassword);
    for (const r of await Promise.all(calls(bravo)))
      expect([403, 404], r.body).toContain(r.statusCode);
    expect(await books()).toEqual({ '1100': -600_000, '1500': 600_000 });

    const books1 = await person('ben', 'bookkeeper', null);
    expect((await register()).rows).toHaveLength(1);
    await ok(api('GET', `/fixed-assets/${id}`, books1));
    await post(`/fixed-assets/${id}/disposals`, sale({ entryDate: d(0, 15) }), books1);
    expect((await detail(id)).disposal).toMatchObject({ byName: 'ben' });
  });

  it('a role that only looks', async () => {
    const id = await add();
    const role = await post('/roles', {
      name: 'Looks',
      copyOf: 'manager',
      permissions: ['assets:view'],
    });
    await post('/staff', {
      displayName: 'Lou',
      roleKey: role.key,
      email: 'lou@alpha.test',
      password: PASSWORD,
      locationId: null,
    });
    const lou = await loginAs(ctx.app, 'lou@alpha.test', PASSWORD);
    await ok(api('GET', REGISTER, lou));
    await ok(api('GET', `/fixed-assets/${id}`, lou));
    for (const [method, url, body] of [
      ['GET', `${REGISTER}/lines?on=expense`, undefined],
      ['POST', REGISTER, asset()],
      ['PATCH', `/fixed-assets/${id}`, { name: 'x' }],
      ['POST', `/fixed-assets/${id}/undo`, { reason: 'x' }],
    ] as const)
      expect((await api(method, url, lou, body)).statusCode).toBe(403);
  });
});
