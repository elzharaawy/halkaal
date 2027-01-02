import { schema } from '@tably/db/pg';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { type LogMailer, ResendMailer } from '../src/mail';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let mail: LogMailer;
beforeAll(async () => {
  ctx = await createTestApp({ HQ_URL: 'https://hq.example.test' });
  mail = ctx.services.mailer as LogMailer;
});
afterAll(() => ctx.app.close());

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
const api = (method: Method, url: string, token: string, payload?: unknown) =>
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

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const base = `/businesses/${biz}/report-schedules`;
const daily = (over: object = {}) => ({
  reportKey: 'sales-summary',
  locationId: null,
  cadence: 'daily',
  minuteOfDay: 23 * 60 + 30,
  covers: 'today',
  membershipIds: [ORG_A.ids.ownerMembership],
  ...over,
});

async function member(roleKey: string, name: string, locationId?: string) {
  const email = `${name.toLowerCase()}@alpha.test`;
  const m = await ok(
    api('POST', '/staff', owner, {
      displayName: name,
      roleKey,
      email,
      password: 'member-password-1',
      ...(locationId ? { locationId } : {}),
    }),
    201,
  );
  return {
    membershipId: m.membershipId as string,
    email,
    token: await loginAs(ctx.app, email, 'member-password-1'),
  };
}

beforeEach(async () => {
  await resetDatabase();
  mail.sent.length = 0;
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

describe('sending scheduled reports', () => {
  it('sends the CSV and a link once when due, and sets the next time', async () => {
    const s = await ok(api('POST', base, owner, daily()), 201);
    const at = new Date(s.nextRunAt);
    expect(await ctx.services.sendReports(new Date(at.getTime() - 1))).toEqual({
      sent: 0,
      problems: 0,
    });
    // Two processes at once: one sends.
    const both = await Promise.all([ctx.services.sendReports(at), ctx.services.sendReports(at)]);
    expect(both.map((r) => r.sent).sort()).toEqual([0, 1]);
    expect(mail.sent).toHaveLength(1);
    const [m] = mail.sent;
    expect(m!.to).toBe(ORG_A.ownerEmail);
    expect(m!.subject).toMatch(/^Sales summary, all locations: \d{4}-\d{2}-\d{2}$/);
    expect(m!.text).toContain('https://hq.example.test/reports/sales?range=custom&from=');
    expect(m!.attachments![0]!.filename).toMatch(/^sales-summary-.*\.csv$/);
    expect(m!.attachments![0]!.content).toContain('Day,Orders,Net sales');
    const { schedules } = await ok(api('GET', base, owner));
    expect(schedules[0]).toMatchObject({ lastProblem: null, lastSentAt: at.toISOString() });
    expect(Date.parse(schedules[0].nextRunAt)).toBeGreaterThan(at.getTime());
  });

  it('each person gets only what their own role may see (decision 8)', async () => {
    const manager = await member('manager', 'Mia', loc);
    const leaver = await member('manager', 'Lee');
    const s = await ok(
      api(
        'POST',
        base,
        owner,
        daily({
          reportKey: 'profit-loss',
          covers: 'last-month',
          membershipIds: [ORG_A.ids.ownerMembership, manager.membershipId, leaver.membershipId],
        }),
      ),
      201,
    );
    await ctx.services.sendReports(new Date(s.nextRunAt));
    expect(mail.sent.map((m) => m.to)).toEqual([ORG_A.ownerEmail]);
    expect(mail.sent[0]!.attachments![0]!.content).toContain('Net profit');
    let list = (await ok(api('GET', base, owner))).schedules;
    expect(list[0].lastProblem).toContain('Lee, Mia may not see this report');

    // Sales: the location's manager gets their location; someone who left gets nothing.
    mail.sent.length = 0;
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    await db
      .update(schema.memberships)
      .set({ isActive: false })
      .where(eq(schema.memberships.id, leaver.membershipId));
    await pool.end();
    await ok(
      api(
        'PUT',
        `/report-schedules/${s.id}`,
        owner,
        daily({ membershipIds: [manager.membershipId] }),
      ),
    );
    list = (await ok(api('GET', base, owner))).schedules;
    await ctx.services.sendReports(new Date(list[0].nextRunAt));
    expect(mail.sent.map((m) => m.to)).toEqual([manager.email]);
    expect(mail.sent[0]!.attachments![0]!.content).toContain(ORG_A.locationName);
  });

  it.each([
    'sales-summary',
    'sales-items',
    'sales-staff',
    'covers',
    'kitchen-times',
    'voids-refunds',
    'complimentary',
    'discounts',
    'kitchen-reprints',
    'stock-value',
    'theoretical-actual',
    'waste',
    'profit-loss',
    'balance-sheet',
    'cash-flow',
    'sales-tax',
  ])('%s can be scheduled and arrives as a CSV', async (reportKey) => {
    const s = await ok(
      api('POST', base, owner, daily({ reportKey, locationId: loc, covers: 'last-7-days' })),
      201,
    );
    await ctx.services.sendReports(new Date(s.nextRunAt));
    const { schedules } = await ok(api('GET', base, owner));
    expect(schedules[0].lastProblem).toBeNull();
    expect(mail.sent).toHaveLength(1);
    const [file] = mail.sent[0]!.attachments!;
    expect(file!.filename).toMatch(/\.csv$/);
    expect(String(file!.content).split('\r\n').length).toBeGreaterThan(1);
  });

  it('goes out as Excel or PDF when asked, else (and for schedules from before) as a CSV', async () => {
    const files = async (format?: string) => {
      const s = await ok(api('POST', base, owner, daily({ locationId: loc, format })), 201);
      mail.sent.length = 0;
      await ctx.services.sendReports(new Date(s.nextRunAt));
      await ok(api('DELETE', `/report-schedules/${s.id}`, owner));
      return { format: s.format, text: mail.sent[0]!.text, file: mail.sent[0]!.attachments![0]! };
    };
    const csv = await files();
    expect(csv).toMatchObject({ format: 'csv', file: { contentType: 'text/csv; charset=utf-8' } });
    expect(csv.text).toContain('as a CSV');
    const start = (content: string | Uint8Array) =>
      Buffer.from(content).subarray(0, 4).toString('latin1');
    const xlsx = await files('xlsx');
    expect(xlsx.format).toBe('xlsx');
    expect(xlsx.text).toContain('as an Excel file');
    expect(xlsx.file.filename).toMatch(/^sales-summary-.*\.xlsx$/);
    expect(start(xlsx.file.content)).toBe('PK\u0003\u0004');
    const pdf = await files('pdf');
    expect(pdf.file).toMatchObject({ contentType: 'application/pdf' });
    expect(pdf.file.filename).toMatch(/\.pdf$/);
    expect(start(pdf.file.content)).toBe('%PDF');
    expect((await api('POST', base, owner, daily({ format: 'docx' }))).statusCode).toBe(400);

    // A row written without a format, as every one before this was.
    const s = await ok(api('POST', base, owner, daily({ format: 'pdf' })), 201);
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    await db.execute(sql`update report_schedules set format = default where id = ${s.id}`);
    await pool.end();
    expect((await ok(api('GET', base, owner))).schedules[0].format).toBe('csv');
  });

  it('sends supplier bills by age as of the last day; the customer ledger and write-offs, with guests’ names, never', async () => {
    const s = await ok(
      api('POST', base, owner, daily({ reportKey: 'supplier-aging', covers: 'yesterday' })),
      201,
    );
    expect(await ctx.services.sendReports(new Date(s.nextRunAt))).toEqual({ sent: 1, problems: 0 });
    const [m] = mail.sent;
    expect(m!.text).toMatch(/\/reports\/supplier-aging\?asOf=\d{4}-\d{2}-\d{2}$/m);
    expect(m!.attachments![0]!.content).toContain(
      'Supplier,Not due,1-30,31-60,61-90,Over 90,Unpaid',
    );
    for (const reportKey of ['customer-ledger', 'write-offs'])
      await fails(api('POST', base, owner, daily({ reportKey })), 400, 'VALIDATION_ERROR');
  });

  it('says that no mail service is set up', async () => {
    expect((await ok(api('GET', base, owner))).emailConfigured).toBe(false);
  });

  it('gives the names, clock and logo of a file to whoever reaches the business, and no location outside', async () => {
    const path = `/businesses/${ORG_A.ids.business}/report-header`;
    expect(await ok(api('GET', path, owner))).toMatchObject({ locationName: null, logo: null });
    const manager = await member('manager', 'Mia', loc);
    expect(await ok(api('GET', `${path}?locationId=${loc}`, manager.token))).toMatchObject({
      locationName: ORG_A.locationName,
      timezone: expect.any(String),
    });
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', path, other)).statusCode).toBe(404);
    expect((await api('GET', `${path}?locationId=${ORG_B.ids.location}`, owner)).statusCode).toBe(
      404,
    );
  });

  it('a mail that fails is reported and does not stop the others', async () => {
    const manager = await member('manager', 'Mia');
    const s = await ok(
      api(
        'POST',
        base,
        owner,
        daily({ membershipIds: [ORG_A.ids.ownerMembership, manager.membershipId] }),
      ),
      201,
    );
    const send = mail.send.bind(mail);
    mail.send = async (m) => {
      if (m.to === ORG_A.ownerEmail) throw new Error('down');
      await send(m);
    };
    try {
      expect(await ctx.services.sendReports(new Date(s.nextRunAt))).toEqual({
        sent: 1,
        problems: 1,
      });
    } finally {
      mail.send = send;
    }
    expect(mail.sent.map((m) => m.to)).toEqual([manager.email]);
    const { schedules } = await ok(api('GET', base, owner));
    expect(schedules[0].lastProblem).toBe(
      `Not sent to ${ORG_A.ownerName}: the e-mail or the report failed`,
    );
  });
});

describe('who may schedule what', () => {
  it('only reports you can open, only to members, and only your own from one location', async () => {
    const manager = await member('manager', 'Mia', loc);
    await fails(
      api('POST', base, manager.token, daily({ reportKey: 'profit-loss' })),
      403,
      'MISSING_PERMISSION',
    );
    await fails(
      api('POST', base, owner, daily({ membershipIds: [ORG_B.ids.ownerMembership] })),
      400,
      'BAD_RECIPIENT',
    );
    // Someone without an e-mail address (a PIN only).
    await fails(
      api('POST', base, owner, daily({ membershipIds: [ORG_A.ids.staffMembership] })),
      400,
      'BAD_RECIPIENT',
    );
    await fails(
      api('POST', base, manager.token, daily({ locationId: ORG_B.ids.location })),
      404,
      'NOT_FOUND',
    );
    const theirs = await ok(api('POST', base, owner, daily()), 201);
    await fails(api('DELETE', `/report-schedules/${theirs.id}`, manager.token), 403, 'NOT_YOURS');
    const mine = await ok(
      api(
        'POST',
        base,
        manager.token,
        daily({ locationId: loc, membershipIds: [manager.membershipId] }),
      ),
      201,
    );
    const seen = await ok(api('GET', base, manager.token));
    expect(seen.schedules.map((s: { id: string }) => s.id)).toEqual([mine.id]);
    expect(seen.people.map((p: { name: string }) => p.name)).toEqual(['Mia']);
    await ok(api('DELETE', `/report-schedules/${mine.id}`, manager.token));

    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('GET', base, other), 404, 'NOT_FOUND');
    await fails(api('DELETE', `/report-schedules/${theirs.id}`, other), 404, 'NOT_FOUND');
  });
});

describe('ResendMailer', () => {
  it('sends the attachment as base64 with an idempotency key, and keeps the address out of errors', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 200;
    const mailer = new ResendMailer('re_test', 'Tably <r@example.test>', (async (
      url: string,
      init: RequestInit,
    ) => {
      calls.push({ url, init });
      return new Response('{"message":"bad to: ana@example.test"}', { status });
    }) as unknown as typeof fetch);
    const message = {
      to: 'ana@example.test',
      subject: 'S',
      text: 'T',
      attachments: [{ filename: 'a.csv', contentType: 'text/csv', content: 'é,1' }],
      idempotencyKey: 'k1',
    };
    await mailer.send(message);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect(calls[0]!.init.headers).toMatchObject({
      authorization: 'Bearer re_test',
      'idempotency-key': 'k1',
    });
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body).toMatchObject({ from: 'Tably <r@example.test>', to: ['ana@example.test'] });
    expect(Buffer.from(body.attachments[0].content, 'base64').toString('utf8')).toBe('é,1');
    status = 422;
    await expect(mailer.send(message)).rejects.toThrow(/^The mail service answered 422$/);
  });
});
