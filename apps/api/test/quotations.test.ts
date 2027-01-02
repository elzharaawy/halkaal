import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type Invoice,
  type InvoiceSettings,
  type NavCounts,
  type PublicQuotationView,
  type Quotation,
  type QuotationList,
  type SalesReport,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import type { LogMailer } from '../src/mail';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

/*
 * Quotations (docs/phase-9-plan.md §7.12): one books nothing, whatever is done with it; a yes makes one draft invoice; what
 * was sent never changes; the link is a secret that shows only what is listed.
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const { org, business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
let owner: string;
let ana: string;
let today: string;
let tax: string;
let bright: string;
let catering: string;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  token: string | null,
  body?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: token ? bearer(token) : {},
    payload: body as never,
  });
type Res = ReturnType<typeof api>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: Res): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function fails(res: Res, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = <T = any>(url: string, body: unknown, token = owner) =>
  ok<T>(api('POST', url, token, body));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const get = <T = any>(url: string, token = owner) => ok<T>(api('GET', url, token));
async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  await post('/staff', { displayName: name, roleKey, email, password: PASSWORD, locationId });
  return loginAs(ctx.app, email, PASSWORD);
}
const count = async (what: string) =>
  Number(
    (await owners.db.execute<{ n: string }>(sql.raw(`select count(*) as n from ${what}`))).rows[0]!
      .n,
  );

const boxes = () => ({
  description: 'Lunch box',
  accountId: catering,
  qtyMilli: 40_000,
  unitPriceMinor: 1_800,
  taxCategoryId: tax,
});
const room = () => ({
  description: 'Upstairs room, one day',
  accountId: catering,
  qtyMilli: 1_000,
  unitPriceMinor: 25_000,
  taxCategoryId: null,
});
const typed = (more: object = {}) => ({
  id: newId(),
  customerId: bright,
  locationId: loc,
  title: 'Team lunch',
  note: null,
  noTax: false,
  lines: [boxes(), room()] as object[],
  ...more,
});
const draft = (more: object = {}, token = owner) =>
  post<Quotation>(`/businesses/${biz}/quotations`, typed(more), token);
const quotation = (id: string, token = owner) => get<Quotation>(`/quotations/${id}`, token);
const sending = (q: Quotation, more: object = {}, token = owner) =>
  api('POST', `/quotations/${q.id}/send`, token, {
    revision: q.revision,
    versionId: q.versions[0]!.id,
    lastDay: addDays(q.today, 30),
    ...more,
  });
const send = (q: Quotation, more: object = {}, token = owner) =>
  ok<Quotation>(sending(q, more, token));
const changing = (q: Quotation, more: object = {}, token = owner) => {
  const { id: _, ...form } = typed(more);
  return api('PUT', `/quotations/${q.id}`, token, { ...form, revision: q.revision });
};
const tokenIn = (q: Quotation) => q.versions.find((v) => v.link)!.link!.split('/q/')[1]!;
const look = (token: string) => api('POST', '/public/quotations/view', null, { token });
const seen = (token: string) => ok<PublicQuotationView>(look(token));
const say = (token: string, answer: 'yes' | 'no', more: object = {}) =>
  api('POST', '/public/quotations/answer', null, { token, answer, name: 'Jamie Reed', ...more });
const byPhone = (q: Quotation, answer: 'yes' | 'no', token = owner, more: object = {}) =>
  api('POST', `/quotations/${q.id}/answer`, token, {
    versionId: q.versions.find((v) => v.sent)!.id,
    answer,
    name: 'Jamie Reed',
    ...more,
  });
const invoiceFrom = async (q: Quotation) => get<Invoice>(`/invoices/${q.invoice!.id}`);

/** Everything about money that a quotation could move. */
async function money() {
  const from = addDays(today, -7);
  const { current } = await get<SalesReport>(
    `/businesses/${biz}/sales-summary?from=${from}&to=${today}`,
  );
  const customer = await get(`/customers/${bright}`);
  return {
    entries: await count('journal_entries'),
    movements: await count('stock_movements'),
    payments: await count('payments'),
    sales: [current.totals.netSalesMinor, current.totals.taxMinor, current.totals.orders],
    owes: customer.credit?.owedMinor ?? null,
  };
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  tax = (await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 }))
    .id;
  ana = await person('Ana', 'manager', loc);
  bright = (
    await post(`/businesses/${biz}/customers`, {
      name: 'Bright Dental',
      isCompany: true,
      consent: true,
      email: 'office@bright.test',
      billingAddress: '12 Mill St',
    })
  ).id;
  await ok(
    api('PUT', `/customers/${bright}/credit`, owner, { limitMinor: 1_000_000, dueDays: 14 }),
  );
  today = (await get(`/customers/${bright}`)).today;
  const chart = await get(`/businesses/${biz}/accounts`);
  catering = chart.accounts.find((a: { code: string }) => a.code === '4020').id;
});

describe('a quotation', () => {
  it('books nothing from first to last, and a yes makes one draft that a person issues', async () => {
    const before = await money();
    const d = await draft();
    expect(d).toMatchObject({ status: 'draft', state: 'draft', number: null });
    expect(d.versions).toMatchObject([
      { no: 1, netMinor: 97_000, taxMinor: 6_390, totalMinor: 103_390, link: null },
    ]);
    const q = await send(d);
    expect(q).toMatchObject({ number: 'QUO-000001', state: 'waiting', invoice: null });
    expect(await money()).toEqual(before);
    const token = tokenIn(q);
    expect(await seen(token)).toEqual({
      state: 'waiting',
      seller: 'Alpha Bistro',
      address: null,
      customer: 'Bright Dental',
      number: 'QUO-000001',
      title: 'Team lunch',
      note: null,
      lastDay: addDays(today, 30),
      lines: [
        {
          description: 'Lunch box',
          qtyMilli: 40_000,
          unitPriceMinor: 1_800,
          discountMinor: 0,
          netMinor: 72_000,
          taxed: true,
        },
        {
          description: 'Upstairs room, one day',
          qtyMilli: 1_000,
          unitPriceMinor: 25_000,
          discountMinor: 0,
          netMinor: 25_000,
          taxed: false,
        },
      ],
      netMinor: 97_000,
      taxes: [{ name: 'Sales tax', ratePpm: 88_750, taxMinor: 6_390 }],
      totalMinor: 103_390,
      answeredBy: null,
    });
    const answers = await Promise.all([say(token, 'yes'), say(token, 'yes')]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(answers[0]!.json()).toMatchObject({ state: 'accepted', answeredBy: 'Jamie Reed' });
    expect(await count('quotation_answers')).toBe(1);
    expect(await count('invoices')).toBe(1);
    expect(await money()).toEqual(before);

    const yes = await quotation(q.id);
    expect(yes).toMatchObject({ state: 'accepted', invoice: { number: null, status: 'draft' } });
    expect(yes.versions[0]!.answer).toMatchObject({ answer: 'yes', recordedBy: null });
    const i = await invoiceFrom(yes);
    expect(i).toMatchObject({
      status: 'draft',
      totalMinor: 103_390,
      taxMinor: 6_390,
      note: 'Quotation QUO-000001: Team lunch',
      quotation: { id: q.id, number: 'QUO-000001' },
      changedRates: [],
    });
    expect(i.lines.map((l) => [l.description, l.qtyMilli, l.totalMinor])).toEqual([
      ['Lunch box', 40_000, 78_390],
      ['Upstairs room, one day', 1_000, 25_000],
    ]);
    const counts = () => get<NavCounts>('/me/nav-counts');
    expect((await counts()).quotationsToInvoice).toBe(1);
    await post(`/invoices/${i.id}/issue`, {
      version: i.version,
      day: today,
      dueOn: addDays(today, 14),
    });
    expect((await counts()).quotationsToInvoice).toBe(0);
    const after = await money();
    expect(after.entries).toBe(before.entries + 1);
    expect(after.owes).toBe(103_390);
    expect((await quotation(q.id)).invoice).toMatchObject({
      number: 'INV-000001',
      status: 'issued',
    });
  });

  it('gives one answer and one draft when yes and no, or two people, come at the same moment', async () => {
    for (let round = 0; round < 6; round++) {
      const q = await send(await draft());
      const t = tokenIn(q);
      const all = await Promise.all([
        say(t, 'yes'),
        say(t, 'no', { reason: 'Too dear' }),
        byPhone(q, 'yes', ana, { name: 'Pam' }),
        say(t, 'yes', { name: 'Somebody else' }),
      ]);
      expect(all.filter((r) => r.statusCode === 200)).toHaveLength(1);
      for (const r of all.filter((x) => x.statusCode !== 200))
        expect([r.statusCode, r.json().error.code]).toEqual([409, 'ALREADY_ANSWERED']);
      const now = await quotation(q.id);
      expect(now.invoice === null).toBe(now.state === 'declined');
      expect(await count(`quotation_answers where quotation_id = '${q.id}'`)).toBe(1);
      expect(await count(`invoices where quotation_id = '${q.id}'`)).toBe(
        now.state === 'accepted' ? 1 : 0,
      );
    }
    expect(await count('journal_entries')).toBe(0);
  });

  it('is saved once per form, and sent once', async () => {
    const body = typed();
    const save = (b: object) => api('POST', `/businesses/${biz}/quotations`, owner, b);
    const twice = await Promise.all([save(body), save(body)]);
    expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    await fails(save({ ...body, title: 'Other' }), 409, 'QUOTATION_EXISTS');
    const q: Quotation = twice[0]!.json();
    const sent = await Promise.all([sending(q), sending(q), sending(q, {}, ana)]);
    expect(sent.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(sent.map((r) => tokenIn(r.json()))).size).toBe(1);
    expect(await count('quotations')).toBe(1);
    await fails(sending(await quotation(q.id), { lastDay: today }), 409, 'ALREADY_SENT');
  });

  it('numbers have no gap, also when many are sent at once and some are refused', async () => {
    const drafts = [];
    for (let n = 0; n < 12; n++) drafts.push(await draft());
    await Promise.all(
      drafts.map((d, n) => sending(d, n % 3 === 0 ? { lastDay: addDays(today, -1) } : {})),
    );
    const { rows } = await owners.db.execute<{ number: number }>(
      sql`select number from quotations where number is not null order by number`,
    );
    expect(rows.map((r) => Number(r.number))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const settings = await get<InvoiceSettings>(`/businesses/${biz}/invoice-settings`);
    expect(settings).toMatchObject({ lastQuotation: 'QUO-000008', lastInvoice: null });
    // Invoices have numbers of their own.
    expect(settings.nextNumber).toBe(1);
  });

  it('refuses what an invoice refuses, and a last day that is over or too far', async () => {
    const make = (more: object) => api('POST', `/businesses/${biz}/quotations`, owner, typed(more));
    await fails(make({ lines: [{ ...boxes(), unitPriceMinor: 0 }] }), 400, 'NOTHING_TO_OFFER');
    const chart = await get(`/businesses/${biz}/accounts`);
    const bank = chart.accounts.find((a: { code: string }) => a.code === '1100').id;
    await fails(make({ lines: [{ ...boxes(), accountId: bank }] }), 400, 'NOT_A_SALES_ACCOUNT');
    await fails(make({ noTax: true }), 409, 'NOT_EXEMPT');
    expect((await make({ title: ' ' })).statusCode).toBe(400);
    const d = await draft();
    await fails(sending(d, { lastDay: addDays(today, -1) }), 400, 'BAD_DATE');
    await fails(sending(d, { lastDay: addDays(today, 367) }), 400, 'BAD_DATE');
    // The rate changed between saving and sending: nobody saw the new total.
    await ok(api('PATCH', `/tax-categories/${tax}`, owner, { ratePpm: 90_000 }));
    await fails(sending(d), 409, 'RATES_CHANGED');
    const again = await ok<Quotation>(changing(d));
    expect(again.versions[0]!.taxMinor).toBe(6_480);
    await send(again);
  });
});

describe('versions', () => {
  it('a change is a new version with a new link; the old one only says so', async () => {
    const q1 = await send(await draft());
    const old = tokenIn(q1);
    const q2 = await ok<Quotation>(
      changing(q1, { title: 'Team lunch, fewer', lines: [{ ...boxes(), qtyMilli: 30_000 }] }),
    );
    expect(q2.versions.map((v) => [v.no, v.sent !== null])).toEqual([
      [2, false],
      [1, true],
    ]);
    // Until the change is sent, the first one stands.
    expect(await seen(old)).toMatchObject({ state: 'waiting', totalMinor: 103_390 });
    const q3 = await send(q2);
    expect(q3.number).toBe(q1.number);
    const now = tokenIn(q3);
    expect(now).not.toBe(old);
    expect(await ok(look(old))).toEqual({
      state: 'replaced',
      seller: 'Alpha Bistro',
      number: 'QUO-000001',
    });
    await fails(say(old, 'yes'), 409, 'NEWER_VERSION');
    expect(await count('invoices')).toBe(0);
    expect(await seen(now)).toMatchObject({ totalMinor: 58_792, title: 'Team lunch, fewer' });
    await ok(say(now, 'yes'));
    expect((await invoiceFrom(await quotation(q1.id))).totalMinor).toBe(58_792);
    await fails(changing(await quotation(q1.id)), 409, 'ALREADY_ACCEPTED');
  });

  it('a yes to what was sent wins over a change nobody sent, whichever comes first', async () => {
    for (let round = 0; round < 5; round++) {
      const q = await send(await draft());
      const t = tokenIn(q);
      const next = await ok<Quotation>(changing(q, { lines: [{ ...boxes(), qtyMilli: 1_000 }] }));
      const [yes, sent] = await Promise.all([say(t, 'yes'), sending(next)]);
      const now = await quotation(q.id);
      if (yes.statusCode === 200) {
        expect(sent.statusCode).toBe(409);
        expect(now.versions.map((v) => v.no)).toEqual([1]);
        expect((await invoiceFrom(now)).totalMinor).toBe(103_390);
      } else {
        expect([yes.json().error.code, sent.statusCode]).toEqual(['NEWER_VERSION', 200]);
        expect(now).toMatchObject({ state: 'waiting', invoice: null });
      }
    }
  });

  it('after a no there can be another one; two people do not overwrite each other', async () => {
    const q = await send(await draft());
    await ok(say(tokenIn(q), 'no', { reason: 'Too many people for us' }));
    const no = await quotation(q.id);
    expect(no).toMatchObject({ state: 'declined', invoice: null });
    expect(no.versions[0]!.answer).toMatchObject({ reason: 'Too many people for us' });
    const [a, b] = await Promise.all([
      changing(no, { title: 'By one' }),
      changing(no, { title: 'By another' }, ana),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const again = await send(await quotation(q.id));
    expect(again).toMatchObject({ state: 'waiting' });
    expect(again.versions).toHaveLength(2);
    await ok(say(tokenIn(again), 'yes'));
    expect((await quotation(q.id)).state).toBe('accepted');
  });

  it('keeps the customer and the venue once sent, and a change not sent can be thrown away', async () => {
    const other = (
      await post(`/businesses/${biz}/customers`, { name: 'Oakwood Studio', consent: true })
    ).id;
    const d = await draft();
    const moved = await ok<Quotation>(changing(d, { customerId: other }));
    expect(moved.customer.name).toBe('Oakwood Studio');
    expect(moved.customer.hasAccount).toBe(false);
    const q = await send(moved);
    await fails(changing(q, { customerId: bright }), 409, 'QUOTATION_SENT');
    const change = await ok<Quotation>(changing(q, { customerId: other, title: 'Other' }));
    const back = await post<Quotation>(`/quotations/${q.id}/discard`, {});
    expect(back.versions).toHaveLength(1);
    expect(back.state).toBe('waiting');
    await fails(sending(change), 409, 'QUOTATION_CHANGED');
    await fails(api('POST', `/quotations/${q.id}/discard`, owner), 409, 'ALREADY_SENT');
    // A yes from somebody without a guest credit account: the draft is there, issuing asks for one.
    await ok(say(tokenIn(q), 'yes'));
    const i = await invoiceFrom(await quotation(q.id));
    const issue = { version: i.version, day: today, dueOn: today };
    await fails(api('POST', `/invoices/${i.id}/issue`, owner, issue), 409, 'NO_CREDIT_ACCOUNT');
    await ok(api('PUT', `/customers/${other}/credit`, owner, { limitMinor: 500_000, dueDays: 14 }));
    await post(`/invoices/${i.id}/issue`, issue);
    expect(await count('journal_entries')).toBe(1);
    const thrown = await post<Quotation>(`/quotations/${(await draft()).id}/discard`, {});
    expect(thrown).toMatchObject({ status: 'discarded', number: null });
  });

  it('a tax rate changed after the yes shows on the draft, which keeps what was accepted', async () => {
    const q = await send(await draft());
    await ok(say(tokenIn(q), 'yes'));
    await ok(api('PATCH', `/tax-categories/${tax}`, owner, { ratePpm: 90_000 }));
    const i = await invoiceFrom(await quotation(q.id));
    expect(i).toMatchObject({ totalMinor: 103_390, changedRates: ['Sales tax'] });
  });

  it('stays as it was sent in the database', async () => {
    const q = await send(await draft());
    await ok(say(tokenIn(q), 'yes'));
    const { db } = owners;
    await expectPgError(
      db.execute(sql`update quotation_versions set total_minor = 1, net_minor = 1, tax_minor = 0`),
      /never changes/,
    );
    await expectPgError(db.execute(sql`delete from quotation_lines`), /never changes/);
    await expectPgError(
      db.execute(sql`update quotation_answers set answer = 'no'`),
      /never changes/,
    );
    await expectPgError(db.execute(sql`delete from quotations`), /stays on record/);
    await expectPgError(
      db.execute(sql`update invoices set quotation_id = null`),
      /quotation of an invoice never changes/,
    );
    // A yes without its draft, and a draft without its yes.
    const q2 = await send(await draft());
    await expectPgError(
      db.execute(sql`insert into quotation_answers (org_id, quotation_id, version_id, answer, name)
        values (${org}, ${q2.id}, ${q2.versions[0]!.id}, 'yes', 'X')`),
      /makes one draft invoice/,
    );
  });
});

describe('the last day', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('counts until it ends for the business, in its own time zone', async () => {
    // The venue is in New York: 03:30 UTC on the 11th is still the 10th there, and its trading day ends at 04:00.
    await owners.db
      .update(schema.locations)
      .set({ timezone: 'America/New_York', dayRolloverHour: 0 })
      .where(eq(schema.locations.id, loc));
    const q = await send(await draft(), { lastDay: today });
    const t = tokenIn(q);
    const midnight = (await get(`/customers/${bright}`)).today as string;
    vi.useFakeTimers({ toFake: ['Date'] });
    // 04:59 UTC in winter is 23:59 in New York.
    vi.setSystemTime(new Date(`${addDays(midnight, 1)}T03:30:00Z`));
    owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    const last = q.versions[0]!.lastDay!;
    expect(await seen(t)).toMatchObject({ state: 'waiting' });
    vi.setSystemTime(new Date(`${addDays(last, 1)}T09:30:00Z`));
    owner = await loginAs(ctx.app, ORG_A.ownerEmail);
    expect(await seen(t)).toMatchObject({ state: 'ended' });
    await fails(say(t, 'yes'), 409, 'QUOTATION_ENDED');
    expect((await quotation(q.id)).state).toBe('ended');
    // Staff may still agree by phone.
    const yes = await ok<Quotation>(byPhone(await quotation(q.id), 'yes'));
    expect(yes.versions[0]!.answer).toMatchObject({
      recordedBy: ORG_A.ownerName ?? expect.any(String),
    });
    expect(yes.state).toBe('accepted');
  });
});

describe('who', () => {
  it('owners and managers of the venue; nobody else, and no other organisation', async () => {
    const q = await send(await draft({}, ana), {}, ana);
    const boris = await person('Boris', 'bookkeeper');
    const second = await post('/locations', {
      businessId: biz,
      name: 'Second',
      timezone: 'America/New_York',
    });
    const max = await person('Max', 'manager', second.id);
    const beta = await loginAs(ctx.app, ORG_B.ownerEmail);
    const calls = (token: string) => [
      api('GET', `/businesses/${biz}/quotations`, token),
      api('POST', `/businesses/${biz}/quotations`, token, typed()),
      api('GET', `/quotations/${q.id}`, token),
      changing(q, {}, token),
      sending(q, {}, token),
      api('POST', `/quotations/${q.id}/mail`, token, { id: newId(), to: 'a@b.test' }),
      byPhone(q, 'yes', token),
      api('POST', `/quotations/${q.id}/withdraw`, token, { reason: 'x' }),
      api('POST', `/quotations/${q.id}/discard`, token),
      api('GET', `/quotations/${q.id}/pdf`, token),
    ];
    for (const r of await Promise.all(calls(boris))) expect(r.statusCode, r.body).toBe(403);
    for (const r of await Promise.all(calls(beta))) expect([403, 404]).toContain(r.statusCode);
    const [list, , ...others] = await Promise.all(calls(max));
    expect(list!.json<QuotationList>().rows).toEqual([]);
    for (const r of others) expect(r.statusCode, r.body).toBe(403);
    expect((await quotation(q.id)).state).toBe('waiting');
    expect(await count('quotations')).toBe(1);
    expect((await get<NavCounts>('/me/nav-counts', boris)).quotationsToInvoice).toBeNull();
  });
});

describe('the secret link', () => {
  it('answers unknown, withdrawn and out of service the same, and is never cached or logged', async () => {
    const q = await send(await draft());
    const t = tokenIn(q);
    const unknown = await look('A'.repeat(43));
    expect(unknown.statusCode).toBe(404);
    for (const bad of ['x', `${t}A`, t.slice(1)]) {
      const r = await look(bad);
      expect([r.statusCode, r.body]).toEqual([404, unknown.body]);
    }
    // Only its hash is in the database.
    const { rows } = await owners.db.execute(
      sql`select row_to_json(v)::text as v from quotation_versions v`,
    );
    expect(JSON.stringify(rows)).not.toContain(t);
    const lines: string[] = [];
    const logged = await buildApp(
      loadConfig({ ...process.env, LOG_LEVEL: 'info', QUEUES_ENABLED: 'false' }),
      { logStream: { write: (line: string) => void lines.push(line) } },
    );
    try {
      const page = await logged.app.inject({
        method: 'POST',
        url: '/api/v1/public/quotations/view',
        payload: { token: t },
      });
      expect(page.headers['cache-control']).toBe('no-store');
      await logged.app.inject({
        method: 'POST',
        url: '/api/v1/public/quotations/answer',
        payload: { token: t, answer: 'no', name: 'Jamie Reed', reason: 'Secret words' },
      });
      expect(lines.join('')).toContain('/public/quotations/answer');
      expect(lines.join('')).not.toMatch(new RegExp(`${t}|Jamie|Secret words`));
    } finally {
      await logged.app.close();
    }

    const q2 = await send(await draft());
    const t2 = tokenIn(q2);
    await owners.db
      .update(schema.subscriptions)
      .set({ status: 'cancelled' })
      .where(eq(schema.subscriptions.orgId, org));
    const off = await look(t2);
    expect([off.statusCode, off.body]).toEqual([404, unknown.body]);
    expect((await say(t2, 'yes')).body).toBe(unknown.body);
    await owners.db
      .update(schema.subscriptions)
      .set({ status: 'trialing' })
      .where(eq(schema.subscriptions.orgId, org));
    expect(
      (await api('POST', `/quotations/${q2.id}/withdraw`, owner, { reason: '' })).statusCode,
    ).toBe(400);
    const gone = await post<Quotation>(`/quotations/${q2.id}/withdraw`, {
      reason: 'Kitchen closed',
    });
    expect(gone).toMatchObject({ state: 'withdrawn', closed: { reason: 'Kitchen closed' } });
    expect(gone.versions[0]!.link).toBeNull();
    expect((await look(t2)).body).toBe(unknown.body);
    expect((await say(t2, 'yes')).body).toBe(unknown.body);
    expect(await count('invoices')).toBe(0);
  });

  it('takes ten answers per link in ten minutes, wherever they come from', async () => {
    const limited = await buildApp(
      loadConfig({
        ...process.env,
        RATE_LIMIT_ENABLED: 'true',
        QUEUES_ENABLED: 'false',
        TRUST_PROXY: 'true',
      }),
    );
    try {
      const q = await send(await draft());
      const t = tokenIn(q);
      const codes = [];
      for (let n = 0; n < 11; n++)
        codes.push(
          (
            await limited.app.inject({
              method: 'POST',
              url: '/api/v1/public/quotations/answer',
              headers: { 'x-forwarded-for': `10.0.0.${n}` },
              payload: { token: t, answer: 'no', name: `Guest ${n}` },
            })
          ).statusCode,
        );
      expect(codes).toEqual([200, ...Array<number>(9).fill(409), 429]);
    } finally {
      await limited.app.close();
    }
  });

  it('a link made with an older key works on, and HQ shows it while the key is listed', async () => {
    const q = await send(await draft());
    const key = process.env.STATUS_LINK_KEYS ?? loadConfig(process.env).STATUS_LINK_KEYS[0]!;
    const fresh = 'a-new-status-link-key-for-this-test-0123456789';
    const withKeys = async (keys: string) => {
      const { app } = await buildApp(
        loadConfig({ ...process.env, STATUS_LINK_KEYS: keys, QUEUES_ENABLED: 'false' }),
      );
      try {
        const page = await app.inject({
          method: 'POST',
          url: '/api/v1/public/quotations/view',
          payload: { token: tokenIn(q) },
        });
        const hq = await app.inject({
          url: `/api/v1/quotations/${q.id}`,
          headers: bearer(owner),
        });
        return [page.statusCode, hq.json<Quotation>().versions[0]!.link];
      } finally {
        await app.close();
      }
    };
    expect(await withKeys(`${fresh},${key.split(',')[0]}`)).toEqual([200, q.versions[0]!.link]);
    expect(await withKeys(fresh)).toEqual([200, null]);
  });
});

describe('customers and mail', () => {
  const mail = () =>
    ctx.services.mailer as unknown as Omit<LogMailer, 'delivers'> & { delivers: boolean };
  afterEach(() => {
    mail().delivers = false;
  });

  it('e-mails the link and the PDF once per form; the quotation is sent whatever becomes of it', async () => {
    const q = await send(await draft());
    const to = { id: newId(), to: 'Office@Bright.test' };
    await fails(api('POST', `/quotations/${q.id}/mail`, owner, to), 409, 'NO_MAIL_SERVICE');
    mail().delivers = true;
    await fails(api('POST', `/quotations/${(await draft()).id}/mail`, owner, to), 409, 'NOT_SENT');
    const before = mail().sent.length;
    await post(`/quotations/${q.id}/mail`, to);
    const after = await post<Quotation>(`/quotations/${q.id}/mail`, to);
    expect(mail().sent.length).toBe(before + 1);
    const m = mail().sent.at(-1)!;
    expect(m.to).toBe('office@bright.test');
    expect(m.text).toContain(q.versions[0]!.link!);
    expect(Buffer.from(m.attachments![0]!.content).subarray(0, 5).toString()).toBe('%PDF-');
    expect(after.mails).toMatchObject([{ to: 'office@bright.test', status: 'sent', version: 1 }]);
    const spy = vi.spyOn(mail(), 'send').mockRejectedValueOnce(new Error('500'));
    const failed = await api('POST', `/quotations/${q.id}/mail`, owner, {
      id: newId(),
      to: 'a@b.test',
    });
    expect(failed.statusCode).toBe(502);
    spy.mockRestore();
    expect(await quotation(q.id)).toMatchObject({
      state: 'waiting',
      mails: [{ status: 'failed' }, {}],
    });
  });

  it('a deleted customer: waiting ones end, their words go, the invoice keeps what it printed', async () => {
    const accepted = await send(await draft({ note: 'Ask for Pam' }));
    await ok(say(tokenIn(accepted), 'yes'));
    const waiting = await send(await draft({ note: 'Ask for Pam' }));
    await ok(changing(waiting, { title: 'Not sent' }));
    const open = await draft({ note: 'Ask for Pam' });
    const t = tokenIn(waiting);
    await ok(api('DELETE', `/customers/${bright}`, owner));
    expect(await quotation(waiting.id)).toMatchObject({
      state: 'withdrawn',
      customer: { id: null, name: 'Deleted customer' },
      versions: [{ note: null, printed: null, link: null, totalMinor: 103_390 }],
    });
    expect(await quotation(open.id)).toMatchObject({ state: 'discarded' });
    expect((await quotation(accepted.id)).versions[0]!.answer).toMatchObject({
      answer: 'yes',
      name: null,
    });
    expect((await look(t)).statusCode).toBe(404);
    expect((await look(tokenIn(accepted))).statusCode).toBe(404);
    const { rows } = await owners.db.execute(sql`
      select row_to_json(v)::text as x from quotation_versions v
      union all select row_to_json(a)::text from quotation_answers a`);
    expect(JSON.stringify(rows)).not.toMatch(/Bright|Jamie|Pam/);
    const list = await get<QuotationList>(`/businesses/${biz}/quotations`);
    expect(new Set(list.rows.map((r) => r.customerName))).toEqual(new Set(['Deleted customer']));
  });

  it('follows a merge, and never leaves a quotation behind for a customer deleted meanwhile', async () => {
    const copy = (await post(`/businesses/${biz}/customers`, { name: 'Bright D', consent: true }))
      .id;
    const q = await send(await draft({ customerId: copy }));
    const { version } = await get(`/customers/${bright}/merge?otherId=${copy}`);
    await post(`/customers/${bright}/merge`, { otherId: copy, version });
    await ok(say(tokenIn(q), 'yes'));
    const now = await quotation(q.id);
    expect(now.customer.id).toBe(bright);
    expect((await invoiceFrom(now)).customer.id).toBe(bright);
    const list = await get<QuotationList>(`/businesses/${biz}/quotations?customerId=${bright}`);
    expect(list.rows).toHaveLength(1);

    const [made] = await Promise.all([
      api('POST', `/businesses/${biz}/quotations`, owner, typed()),
      ok(api('DELETE', `/customers/${bright}`, owner)),
    ]);
    if (made.statusCode === 201)
      expect((await quotation(made.json<Quotation>().id)).state).toBe('discarded');
    else expect(made.statusCode).toBe(404);
  });
});

describe('the list', () => {
  it('counts what waits, what was accepted and what ends soon', async () => {
    await draft();
    await send(await draft(), { lastDay: addDays(today, 3) });
    await send(await draft());
    const yes = await send(await draft());
    await ok(say(tokenIn(yes), 'yes'));
    const no = await send(await draft());
    await ok(say(tokenIn(no), 'no', { reason: 'Too dear' }));
    const list = await get<QuotationList>(`/businesses/${biz}/quotations`, ana);
    expect(list.tiles).toEqual({
      waiting: 2,
      waitingMinor: 206_780,
      toInvoice: 1,
      toInvoiceMinor: 103_390,
      ending: 1,
      endingFirst: 'Bright Dental',
      drafts: 1,
    });
    expect(list.rows.map((r) => r.state)).toEqual([
      'declined',
      'accepted',
      'waiting',
      'waiting',
      'draft',
    ]);
    const only = await get<QuotationList>(`/businesses/${biz}/quotations?filter=declined`);
    expect(only.rows).toMatchObject([{ answerReason: 'Too dear' }]);
  });
});
