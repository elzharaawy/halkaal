import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
});

const api = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: unknown) =>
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
async function refused(res: Awaited<ReturnType<typeof api>>, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error.code).toBe(code);
}

type Account = { id: string; code: string; balanceMinor: number };
const chart = async () =>
  (await ok(await api('GET', `/businesses/${biz}/accounts`, owner))).accounts as Account[];
let acct: Record<string, string>;
const balance = async (code: string) => (await chart()).find((a) => a.code === code)!.balanceMinor;

async function member(roleKey: string, email: string, locationId?: string) {
  await ok(
    await api('POST', '/staff', owner, {
      displayName: email === 'books@alpha.test' ? 'Bea Books' : email,
      roleKey,
      email,
      password: 'member-password-1',
      ...(locationId ? { locationId } : {}),
    }),
    201,
  );
  return loginAs(ctx.app, email, 'member-password-1');
}

/** Rent accrual: Dr 6300 supplies, Cr 2300 accounts payable (neither a system account). */
const rent = (amountMinor: number, extra: Record<string, unknown> = {}) => ({
  entryDate: '2026-12-31',
  description: 'Accrual · December cleaning',
  note: 'Cleaner invoices in January',
  locationId: loc,
  submit: true,
  lines: [
    { accountId: acct['6300'], debitMinor: amountMinor, creditMinor: 0, memo: 'Cleaning' },
    { accountId: acct['2300'], debitMinor: 0, creditMinor: amountMinor },
  ],
  ...extra,
});
const create = (body: unknown, token = owner) =>
  api('POST', `/businesses/${biz}/manual-entries`, token, body);

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  acct = Object.fromEntries((await chart()).map((a) => [a.code, a.id]));
});

describe('manual entries', () => {
  it.each([50_000, 50_001, 25_000_000])(
    'posts %i cents at once, with its audit and a JE number',
    async (amount) => {
      const m = await ok(await create(rent(amount)), 201);
      expect(m.status).toBe('posted');
      expect(m).not.toHaveProperty('needsApproval');
      expect(m.requestedByName).toBe(ORG_A.ownerName);
      expect(m.decidedByName).toBe(ORG_A.ownerName);
      expect(m.entry.ref).toMatch(/^JE-\d{6}$/);
      expect(m.locationName).toBe(ORG_A.locationName);
      expect(await balance('6300')).toBe(amount);
      expect(await balance('2300')).toBe(amount);

      const detail = await ok(await api('GET', `/journal-entries/${m.entry.id}`, owner));
      expect(detail.source).toMatchObject({ label: 'Manual entry', refId: m.id });
    },
  );

  it('posts a large draft at once when it is submitted', async () => {
    const draft = await ok(await create(rent(90_000, { submit: false })), 201);
    expect(draft.status).toBe('draft');
    expect(await balance('6300')).toBe(0);
    const posted = await ok(await api('PUT', `/manual-entries/${draft.id}`, owner, rent(90_000)));
    expect(posted.status).toBe('posted');
    expect(await balance('6300')).toBe(90_000);
  });

  it('drafts can be half typed, edited, withdrawn; posted ones cannot change', async () => {
    const draft = await ok(
      await create({ ...rent(10_000), submit: false, lines: [rent(10_000).lines[0]] }),
      201,
    );
    expect(draft.status).toBe('draft');
    expect(draft.canEdit).toBe(true);
    const edited = await ok(await api('PUT', `/manual-entries/${draft.id}`, owner, rent(12_000)));
    expect(edited.status).toBe('posted');
    expect(await balance('6300')).toBe(12_000);
    await refused(
      await api('PUT', `/manual-entries/${draft.id}`, owner, rent(1)),
      409,
      'NOT_A_DRAFT',
    );

    const other = await ok(await create({ ...rent(5_000), submit: false }), 201);
    const gone = await ok(await api('POST', `/manual-entries/${other.id}/withdraw`, owner));
    expect(gone.status).toBe('withdrawn');
    await refused(
      await api('POST', `/manual-entries/${other.id}/withdraw`, owner),
      409,
      'NOT_OPEN',
    );
  });

  it('refuses system accounts, unbalanced lines and another business', async () => {
    const tips = rent(1_000);
    tips.lines[1] = { accountId: acct['2200'], debitMinor: 0, creditMinor: 1_000 };
    await refused(await create(tips), 400, 'SYSTEM_ACCOUNT');
    // Even a draft may not name a system account.
    await refused(await create({ ...tips, submit: false }), 400, 'SYSTEM_ACCOUNT');

    const off = rent(1_000);
    off.lines[1] = { accountId: acct['2300'], debitMinor: 0, creditMinor: 999 };
    await refused(await create(off), 400, 'UNBALANCED');

    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail);
    const cross = await create(rent(1_000), bravo);
    expect([403, 404]).toContain(cross.statusCode);
  });

  it('needs finance:manage, business-wide', async () => {
    const manager = await member('manager', 'mgr@alpha.test', loc);
    expect((await create(rent(1_000), manager)).statusCode).toBe(403);
    const local = await member('bookkeeper', 'local@alpha.test', loc);
    await refused(await create(rent(1_000), local), 403, 'OUT_OF_SCOPE');
  });

  it('posts the automatic reversal on its day', async () => {
    const m = await ok(await create(rent(30_000, { autoReverseOn: '2027-01-01' })), 201);
    expect(m.autoReversal.ref).toMatch(/^JE-\d{6}$/);
    expect(await balance('6300')).toBe(0);
    const auto = await ok(await api('GET', `/journal-entries/${m.autoReversal.id}`, owner));
    expect(auto.entry.entryDate).toBe('2027-01-01');
    expect(auto.reverses.id).toBe(m.entry.id);
  });

  it('reverses a manual entry once, whatever the amount', async () => {
    const books = await member('bookkeeper', 'books@alpha.test');
    const big = await ok(await create(rent(80_000), books), 201);
    const back = await ok(
      await api('POST', `/journal-entries/${big.entry.id}/reverse`, books, {
        entryDate: '2027-01-02',
        reason: 'Booked twice',
      }),
      201,
    );
    expect(back).toMatchObject({ kind: 'reversal', status: 'posted' });
    expect(back.reverses.id).toBe(big.entry.id);
    expect(await balance('6300')).toBe(0);
    await refused(
      await api('POST', `/journal-entries/${big.entry.id}/reverse`, owner, {
        entryDate: '2027-01-02',
        reason: 'Again',
      }),
      409,
      'ALREADY_REVERSED',
    );
  });

  it('only reverses manual entries here, never before their date', async () => {
    const m = await ok(await create(rent(1_000)), 201);
    await refused(
      await api('POST', `/journal-entries/${m.entry.id}/reverse`, owner, {
        entryDate: '2026-12-30',
        reason: 'Early',
      }),
      400,
      'BAD_DATE',
    );
    const auto = await ok(await create(rent(1_000, { autoReverseOn: '2027-01-01' })), 201);
    await refused(
      await api('POST', `/journal-entries/${auto.autoReversal.id}/reverse`, owner, {
        entryDate: '2027-01-02',
        reason: 'Reverse the reversal',
      }),
      409,
      'NOT_MANUAL',
    );
  });
});

describe('requests left waiting by the old $500 rule', () => {
  /** A request as the old rule left it: submitted, in no book. */
  async function waiting(token = owner, amount = 90_000) {
    const draft = await ok(await create(rent(amount, { submit: false }), token), 201);
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const t = schema.manualEntryRequests;
    try {
      await withTenant(db, ORG_A.ids.org, (tx) =>
        tx
          .update(t)
          .set({ status: 'pending', submittedAt: new Date('2026-12-01T10:00:00Z') })
          .where(eq(t.id, draft.id)),
      );
    } finally {
      await pool.end();
    }
    return draft.id as string;
  }

  it('do not post by themselves; the person who typed one may approve it', async () => {
    const id = await waiting();
    await ok(await create(rent(1_000)), 201);
    const seen = await ok(await api('GET', `/manual-entries/${id}`, owner));
    expect(seen).toMatchObject({ status: 'pending', entry: null, canDecide: true, canEdit: true });
    expect(await balance('6300')).toBe(1_000);

    const posted = await ok(await api('POST', `/manual-entries/${id}/approve`, owner));
    expect(posted).toMatchObject({ status: 'posted', decidedByName: ORG_A.ownerName });
    expect(await balance('6300')).toBe(91_000);
    await refused(await api('POST', `/manual-entries/${id}/approve`, owner), 409, 'NOT_PENDING');
  });

  it('can be approved by somebody else, but only with finance:approve', async () => {
    const id = await waiting();
    const manager = await member('manager', 'mgr@alpha.test', loc);
    await refused(
      await api('POST', `/manual-entries/${id}/approve`, manager),
      403,
      'MISSING_PERMISSION',
    );
    const books = await member('bookkeeper', 'books@alpha.test');
    const posted = await ok(await api('POST', `/manual-entries/${id}/approve`, books));
    expect(posted).toMatchObject({
      status: 'posted',
      requestedByName: ORG_A.ownerName,
      decidedByName: 'Bea Books',
    });
  });

  it('can be rejected with a reason, or withdrawn, and then post nothing', async () => {
    const id = await waiting();
    const rejected = await ok(
      await api('POST', `/manual-entries/${id}/reject`, owner, { reason: 'Wrong month' }),
    );
    expect(rejected).toMatchObject({ status: 'rejected', rejectReason: 'Wrong month' });
    const list = await ok(
      await api('GET', `/businesses/${biz}/manual-entries?status=rejected`, owner),
    );
    expect(list.entries.map((e: { id: string }) => e.id)).toEqual([id]);

    const other = await waiting();
    const gone = await ok(await api('POST', `/manual-entries/${other}/withdraw`, owner));
    expect(gone.status).toBe('withdrawn');
    expect(await balance('6300')).toBe(0);
  });
});

describe('manual entry requests in the database', () => {
  it('are never deleted and cannot change once closed', async () => {
    const m = await ok(await create(rent(1_000)), 201);
    const draft = await ok(await create({ ...rent(2_000), submit: false }), 201);
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const t = schema.manualEntryRequests;
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) => tx.delete(t).where(eq(t.id, draft.id))),
        /permission denied/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx.update(t).set({ description: 'Changed' }).where(eq(t.id, m.id)),
        ),
        /is closed/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx.update(t).set({ requestedByName: 'Someone else' }).where(eq(t.id, draft.id)),
        ),
        /cannot change hands/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx.update(t).set({ status: 'posted' }).where(eq(t.id, draft.id)),
        ),
        /names its journal entry/,
      );
    } finally {
      await pool.end();
    }
  });
});
