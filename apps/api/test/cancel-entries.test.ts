import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { schema } from '@tably/db/pg';
import { migrationsFolder } from '@tably/db/migrations';
import type { JournalEntryDetail, JournalList, Role, TrialBalanceReport } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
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

// Changing and deleting posted manual entries: nothing posted is touched, the opposite entry cancels it (and its
// automatic reversal), once, by those who may.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let acct: Record<string, string>;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { accounts } = await ok(api('GET', `/businesses/${biz}/accounts`, owner));
  acct = Object.fromEntries(accounts.map((a: { code: string; id: string }) => [a.code, a.id]));
});

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const DAY = '2026-12-10';
const PASSWORD = 'member-password-1';
const api = (method: 'GET' | 'POST', url: string, token: string, body?: unknown) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}

/** Dr 6300, Cr 2300. */
const typed = (amountMinor: number, extra: Record<string, unknown> = {}) => ({
  entryDate: DAY,
  description: 'December cleaning',
  note: null,
  locationId: loc,
  lines: [
    { accountId: acct['6300'], debitMinor: amountMinor, creditMinor: 0, memo: 'Cleaning' },
    { accountId: acct['2300'], debitMinor: 0, creditMinor: amountMinor },
  ],
  ...extra,
});
async function post(amountMinor: number, extra: Record<string, unknown> = {}, token = owner) {
  const m = await ok(
    api('POST', `/businesses/${biz}/manual-entries`, token, {
      ...typed(amountMinor, extra),
      submit: true,
    }),
    201,
  );
  return { id: m.entry.id as string, autoId: (m.autoReversal?.id ?? null) as string | null };
}
interface Done {
  entryId: string;
  oppositeId: string;
  autoOppositeId: string | null;
  correctedId: string | null;
}
const del = (id: string, token = owner, extra = {}) =>
  api('POST', `/journal-entries/${id}/delete`, token, { reason: 'Typed twice', ...extra });
const change = (id: string, entry: unknown, token = owner, extra = {}) =>
  api('POST', `/journal-entries/${id}/change`, token, { reason: 'Wrong amount', entry, ...extra });
const detail = (id: string) => ok<JournalEntryDetail>(api('GET', `/journal-entries/${id}`, owner));

/** What the trial balance holds on a day, by code (debit positive), having checked that it balances. */
async function books(asOf: string) {
  const tb = await ok<TrialBalanceReport>(
    api('GET', `/businesses/${biz}/trial-balance?asOf=${asOf}`, owner),
  );
  expect(tb.totalDebitMinor).toBe(tb.totalCreditMinor);
  return Object.fromEntries(
    tb.rows
      .map((r) => [r.code, r.debitMinor - r.creditMinor] as const)
      .filter(([, net]) => net !== 0),
  );
}
const EMPTY = {};
const owes = (minor: number) => ({ '2300': -minor, '6300': minor });

async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  await ok(
    api('POST', '/staff', owner, {
      displayName: name,
      roleKey,
      locationId,
      email,
      password: PASSWORD,
    }),
    201,
  );
  return loginAs(ctx.app, email, PASSWORD);
}
async function withPermissions(name: string, permissions: string[], locationId?: string) {
  const role = await ok<Role>(
    api('POST', '/roles', owner, { name, copyOf: 'bookkeeper', permissions }),
    201,
  );
  return person(name, role.key, locationId ?? null);
}

describe('deleting a posted entry', () => {
  it('posts the opposite on the same day, says who, when and why, and touches nothing posted', async () => {
    const e = await post(75_000);
    const before = await detail(e.id);
    expect(before).toMatchObject({ canChange: true, canDelete: true, cancellation: null });
    expect(await books(DAY)).toEqual(owes(75_000));

    const done = await ok<Done>(del(e.id), 201);
    expect(done).toMatchObject({ entryId: e.id, autoOppositeId: null, correctedId: null });
    expect(await books(DAY)).toEqual(EMPTY);
    expect(await books('2099-12-31')).toEqual(EMPTY);

    const after = await detail(e.id);
    expect(after.lines).toEqual(before.lines);
    expect(after.entry).toMatchObject({ ...before.entry, cancelled: 'delete' });
    expect(after).toMatchObject({
      canChange: false,
      canDelete: false,
      cancellation: {
        how: 'delete',
        byName: ORG_A.ownerName,
        reason: 'Typed twice',
        original: { id: e.id, ref: before.entry.ref },
        opposite: { id: done.oppositeId },
        corrected: null,
      },
    });
    expect(Date.parse(after.cancellation!.at)).toBeGreaterThan(Date.now() - 60_000);
    const opposite = await detail(done.oppositeId);
    expect(opposite.entry.entryDate).toBe(DAY);
    expect(opposite.reverses?.id).toBe(e.id);
    expect(opposite.cancellation).toMatchObject({ how: 'delete', original: { id: e.id } });
    expect(opposite.entry.ref).not.toBe('JE-000000');
  });

  it('on a later day when asked, never before the entry', async () => {
    const e = await post(1_000);
    await fails(del(e.id, owner, { entryDate: '2026-12-09' }), 400, 'BAD_DATE');
    await ok(del(e.id, owner, { entryDate: '2026-12-15' }), 201);
    expect(await books('2026-12-14')).toEqual(owes(1_000));
    expect(await books('2026-12-15')).toEqual(EMPTY);
  });

  it('needs a reason', async () => {
    const e = await post(1_000);
    expect((await del(e.id, owner, { reason: '  ' })).statusCode).toBe(400);
    expect(await books(DAY)).toEqual(owes(1_000));
  });

  it('cancels the automatic reversal too', async () => {
    const e = await post(30_000, { autoReverseOn: '2027-01-01' });
    expect(await books('2026-12-31')).toEqual(owes(30_000));
    expect(await books('2027-01-01')).toEqual(EMPTY);
    const done = await ok<Done>(del(e.id), 201);
    for (const day of [DAY, '2026-12-31', '2027-01-01', '2099-12-31'])
      expect(await books(day)).toEqual(EMPTY);
    const auto = await detail(done.autoOppositeId!);
    expect(auto.entry.entryDate).toBe('2027-01-01');
    expect(auto.reverses?.id).toBe(e.autoId);
    expect((await detail(e.autoId!)).cancellation).toMatchObject({
      how: 'delete',
      original: { id: e.id },
      autoReversal: { id: e.autoId },
      autoOpposite: { id: done.autoOppositeId },
    });
  });

  it('leaves nothing over between the days when the opposite comes after the automatic reversal', async () => {
    const e = await post(30_000, { autoReverseOn: '2026-12-12' });
    await ok(del(e.id, owner, { entryDate: '2026-12-20' }), 201);
    expect(await books('2026-12-11')).toEqual(owes(30_000));
    for (const day of ['2026-12-12', '2026-12-19', '2026-12-20', '2099-12-31'])
      expect(await books(day)).toEqual(EMPTY);
  });
});

describe('changing a posted entry', () => {
  it('posts the opposite and a corrected entry, linked to the old one', async () => {
    const e = await post(75_000);
    const done = await ok<Done>(
      change(e.id, typed(57_000, { description: 'Cleaning, right' })),
      201,
    );
    expect(await books(DAY)).toEqual(owes(57_000));
    const old = await detail(e.id);
    expect(old.entry.cancelled).toBe('change');
    expect(old.cancellation).toMatchObject({
      how: 'change',
      byName: ORG_A.ownerName,
      reason: 'Wrong amount',
      opposite: { id: done.oppositeId },
      corrected: { id: done.correctedId },
    });
    const corrected = await detail(done.correctedId!);
    expect(corrected).toMatchObject({
      corrects: { id: e.id, ref: old.entry.ref },
      cancellation: null,
      canChange: true,
      canDelete: true,
      reverses: null,
    });
    expect(corrected.entry).toMatchObject({ description: 'Cleaning, right', cancelled: null });

    // The corrected one is an entry of its own.
    await ok(change(done.correctedId!, typed(58_000)), 201);
    expect(await books(DAY)).toEqual(owes(58_000));
  });

  it('cancels the automatic reversal, and gives the corrected entry its own', async () => {
    const e = await post(30_000, { autoReverseOn: '2027-01-01' });
    await ok(change(e.id, typed(20_000, { autoReverseOn: '2027-01-05' })), 201);
    expect(await books('2026-12-31')).toEqual(owes(20_000));
    expect(await books('2027-01-04')).toEqual(owes(20_000));
    expect(await books('2027-01-05')).toEqual(EMPTY);

    const f = await post(1_000, { autoReverseOn: '2027-01-01' });
    await ok(change(f.id, typed(4_000)), 201);
    expect(await books('2099-12-31')).toEqual(owes(4_000));
  });

  it('posts nothing at all when the corrected entry cannot post', async () => {
    const e = await post(30_000);
    const off = typed(1_000);
    off.lines[1] = { accountId: acct['2300'], debitMinor: 0, creditMinor: 999 };
    await fails(change(e.id, off), 400, 'UNBALANCED');
    const tips = typed(1_000);
    tips.lines[1] = { accountId: acct['2200'], debitMinor: 0, creditMinor: 1_000 };
    await fails(change(e.id, tips), 400, 'SYSTEM_ACCOUNT');
    await fails(change(e.id, typed(1_000), owner, { reverseOn: '2026-12-01' }), 400, 'BAD_DATE');
    expect((await detail(e.id)).cancellation).toBeNull();
    expect(await books('2099-12-31')).toEqual(owes(30_000));
    await ok(change(e.id, typed(1_000)), 201);
  });
});

describe('only once', () => {
  it('whichever comes first, also when two people press at the same time', async () => {
    const deleted = await post(1_000);
    await ok(del(deleted.id), 201);
    await fails(del(deleted.id), 409, 'ALREADY_CANCELLED');
    await fails(change(deleted.id, typed(5_000)), 409, 'ALREADY_CANCELLED');
    const changed = await post(2_000);
    await ok(change(changed.id, typed(2_500)), 201);
    await fails(change(changed.id, typed(5_000)), 409, 'ALREADY_CANCELLED');
    await fails(del(changed.id), 409, 'ALREADY_CANCELLED');
    expect(await books(DAY)).toEqual(owes(2_500));

    const raced = await post(4_000);
    const both = await Promise.all([del(raced.id), change(raced.id, typed(4_000))]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const left = both[0]!.statusCode === 201 ? 0 : 4_000;
    expect(await books(DAY)).toEqual(owes(2_500 + left));
  });

  it('not while a reversal asked for before is still waiting', async () => {
    const e = await post(90_000);
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    try {
      await withTenant(db, ORG_A.ids.org, (tx) =>
        tx.insert(schema.manualEntryRequests).values({
          orgId: ORG_A.ids.org,
          businessId: biz,
          kind: 'reversal',
          status: 'pending',
          entryDate: DAY,
          description: 'Reversal',
          lines: [],
          debitMinor: 90_000,
          creditMinor: 90_000,
          reversesEntryId: e.id,
          requestedByUserId: ORG_A.ids.ownerUser,
          requestedByName: ORG_A.ownerName,
        }),
      );
    } finally {
      await pool.end();
    }
    expect(await detail(e.id)).toMatchObject({ canChange: false, canDelete: false });
    await fails(del(e.id), 409, 'REVERSAL_WAITING');
    await fails(change(e.id, typed(1_000)), 409, 'REVERSAL_WAITING');
  });
});

describe('only entries typed by hand', () => {
  it('refuses what Tably posted, and every reversal', async () => {
    const expense = await ok(
      api('POST', `/businesses/${biz}/expenses`, owner, {
        id: '019b2a00-0009-7000-8000-000000000001',
        locationId: loc,
        accountId: acct['6300'],
        amountMinor: 4_250,
        paidFrom: 'bank',
        paidOn: DAY,
      }),
      201,
    );
    expect(expense).toBeTruthy();
    const { entries } = await ok<JournalList>(
      api('GET', `/businesses/${biz}/journal?from=${DAY}&to=${DAY}`, owner),
    );
    const automatic = entries.find((x) => x.sourceType === 'expense')!;
    const e = await post(1_000, { autoReverseOn: '2027-01-01' });
    const done = await ok<Done>(del(e.id), 201);
    for (const id of [automatic.id, e.autoId!, done.oppositeId, done.autoOppositeId!]) {
      expect(await detail(id)).toMatchObject({ canChange: false, canDelete: false });
      await fails(del(id), 409, 'NOT_MANUAL');
      await fails(change(id, typed(1_000)), 409, 'NOT_MANUAL');
    }
    expect((await api('POST', `/journal-entries/${e.id}/reverse`, owner, {})).statusCode).toBe(404);
  });
});

describe('a locked month', () => {
  it('takes neither the opposite nor the corrected entry; an open day does', async () => {
    const e = await post(9_000, { entryDate: '2026-11-20', autoReverseOn: '2026-11-25' });
    const f = await post(1_000, { entryDate: '2026-11-20' });
    await ok(api('POST', `/businesses/${biz}/period-locks`, owner, { month: '2026-11' }), 201);
    await fails(del(e.id), 409, 'PERIOD_LOCKED');
    await fails(change(f.id, typed(2_000)), 409, 'PERIOD_LOCKED');
    await fails(
      change(f.id, typed(2_000, { entryDate: '2026-11-20' }), owner, { reverseOn: '2026-12-01' }),
      409,
      'PERIOD_LOCKED',
    );
    expect(await books('2026-11-30')).toEqual(owes(1_000));

    await ok(del(e.id, owner, { entryDate: '2026-12-01' }), 201);
    await ok(change(f.id, typed(2_000), owner, { reverseOn: '2026-12-01' }), 201);
    // November is as it was locked.
    expect(await books('2026-11-30')).toEqual(owes(1_000));
    expect(await books('2026-12-01')).toEqual(EMPTY);
    expect(await books(DAY)).toEqual(owes(2_000));
  });
});

describe('who may', () => {
  it('change with one permission, delete with the other, neither without', async () => {
    const may = async (token: string) => {
      const e = await post(1_000);
      const d = await ok<JournalEntryDetail>(api('GET', `/journal-entries/${e.id}`, token));
      const changed = await change(e.id, typed(1_000), token);
      const deleted = await del(
        changed.statusCode === 201 ? changed.json().correctedId : e.id,
        token,
      );
      for (const r of [changed, deleted])
        if (r.statusCode !== 201) {
          expect(r.statusCode, r.body).toBe(403);
          expect(r.json().error.code).toBe('MISSING_PERMISSION');
        }
      const got = { change: changed.statusCode === 201, delete: deleted.statusCode === 201 };
      expect({ change: d.canChange, delete: d.canDelete }).toEqual(got);
      return got;
    };
    const changer = await withPermissions('Changer', ['finance:edit_posted']);
    const deleter = await withPermissions('Deleter', ['finance:delete_posted']);
    const neither = await withPermissions('Neither', ['finance:manage', 'finance:approve']);
    expect(await may(changer)).toEqual({ change: true, delete: false });
    expect(await may(deleter)).toEqual({ change: false, delete: true });
    expect(await may(neither)).toEqual({ change: false, delete: false });
    expect(await may(await person('Bea', 'bookkeeper'))).toEqual({ change: true, delete: false });
    expect(await may(owner)).toEqual({ change: true, delete: true });
    const manager = await person('Mia', 'manager');
    const e = await post(1_000);
    await fails(change(e.id, typed(1_000), manager), 403, 'MISSING_PERMISSION');
    await fails(del(e.id, manager), 403, 'MISSING_PERMISSION');
  });

  it('nobody limited to one location, nor another organisation', async () => {
    const e = await post(1_000);
    const local = await withPermissions(
      'Local',
      ['finance:edit_posted', 'finance:delete_posted'],
      loc,
    );
    await fails(change(e.id, typed(1_000), local), 403, 'OUT_OF_SCOPE');
    await fails(del(e.id, local), 403, 'OUT_OF_SCOPE');
    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(del(e.id, bravo), 404, 'NOT_FOUND');
    await fails(change(e.id, typed(1_000), bravo), 404, 'NOT_FOUND');
    expect(await books(DAY)).toEqual(owes(1_000));
  });

  it('are on the roles page: both bring "see the books" with them', async () => {
    const { roles } = await ok<{ roles: Role[] }>(api('GET', '/roles', owner));
    const has = (key: string) =>
      roles
        .find((r) => r.key === key)!
        .permissions.filter((p) => /_posted$/.test(p))
        .sort();
    expect(has('owner')).toEqual(['finance:delete_posted', 'finance:edit_posted']);
    expect(has('bookkeeper')).toEqual(['finance:edit_posted']);
    for (const key of ['manager', 'staff', 'payroll_admin']) expect(has(key)).toEqual([]);
    await ok(
      api('POST', '/roles', owner, {
        name: 'Fixer',
        copyOf: 'staff',
        permissions: ['finance:delete_posted'],
      }),
      201,
    );
    const { roles: now } = await ok<{ roles: Role[] }>(api('GET', '/roles', owner));
    expect(now.find((r) => r.name === 'Fixer')!.permissions).toEqual([
      'finance:view',
      'finance:delete_posted',
    ]);
  });

  it('reach existing roles by migration, but only the built-in ones', async () => {
    const dir = migrationsFolder('pg');
    const text = readdirSync(dir)
      .filter((f) => f.endsWith('_rules.sql'))
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .find((t) => t.includes('finance:delete_posted'))!;
    const updates = text
      .split('--> statement-breakpoint')
      .filter((s) => /UPDATE roles SET permissions/.test(s));
    expect(updates).toHaveLength(2);
    await ok(
      api('POST', '/roles', owner, {
        name: 'My books',
        copyOf: 'bookkeeper',
        permissions: ['finance:manage'],
      }),
      201,
    );
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    try {
      await db.execute(sql`update roles set permissions = array_remove(array_remove(permissions,
        'finance:edit_posted'), 'finance:delete_posted') where is_system`);
      // Twice: a role that has it already keeps it once.
      for (const s of [...updates, ...updates]) await db.execute(sql.raw(s));
      const rows = await db
        .select()
        .from(schema.roles)
        .where(eq(schema.roles.orgId, ORG_A.ids.org));
      const got = Object.fromEntries(
        rows.map((r) => [
          r.isSystem ? r.key : 'own',
          r.permissions.filter((p) => p.endsWith('_posted')).sort(),
        ]),
      );
      expect(got).toEqual({
        owner: ['finance:delete_posted', 'finance:edit_posted'],
        bookkeeper: ['finance:edit_posted'],
        manager: [],
        staff: [],
        payroll_admin: [],
        own: [],
      });
    } finally {
      await pool.end();
    }
  });
});

describe('the journal', () => {
  it('leaves cancelled entries and their opposites out when asked; everything else counts them', async () => {
    const kept = await post(500);
    const changed = await post(30_000, { autoReverseOn: '2026-12-20' });
    const c = await ok<Done>(change(changed.id, typed(20_000)), 201);
    const deleted = await post(7_000);
    await ok(del(deleted.id), 201);
    const range = 'from=2026-12-01&to=2026-12-31';
    const list = (extra = '') =>
      ok<JournalList>(api('GET', `/businesses/${biz}/journal?${range}${extra}`, owner));
    const hidden = await list('&hideCancelled=true');
    expect(hidden.entries.map((e) => e.id).sort()).toEqual([kept.id, c.correctedId!].sort());
    expect(hidden).toMatchObject({ total: 2, cancelledHidden: 6 });

    const all = await list();
    expect(all).toMatchObject({ total: 8, cancelledHidden: 0 });
    const how = Object.fromEntries(all.entries.map((e) => [e.id, e.cancelled]));
    expect(how).toMatchObject({
      [kept.id]: null,
      [c.correctedId!]: null,
      [changed.id]: 'change',
      [changed.autoId!]: 'change',
      [c.oppositeId]: 'change',
      [c.autoOppositeId!]: 'change',
      [deleted.id]: 'delete',
    });

    const gl = await ok(
      api('GET', `/businesses/${biz}/general-ledger?accountId=${acct['6300']}&${range}`, owner),
    );
    expect(gl.rows).toHaveLength(8);
    expect(gl.closingMinor).toBe(20_500);
    const exported = await ok(api('GET', `/businesses/${biz}/journal-export?month=2026-12`, owner));
    expect(exported.lines).toHaveLength(16);
  });
});

describe('in the database', () => {
  it('posted entries still cannot be updated or deleted, nor a cancellation rewritten', async () => {
    const e = await post(1_000);
    const done = await ok<Done>(change(e.id, typed(2_000)), 201);
    const { journalEntries, journalLines, manualEntryRequests: requests } = schema;
    for (const url of [process.env.DATABASE_URL!, process.env.DATABASE_OWNER_URL!]) {
      const { db, pool } = createDb(url);
      const run = <T>(f: Parameters<typeof withTenant<T>>[2]) => withTenant(db, ORG_A.ids.org, f);
      try {
        for (const id of [e.id, done.oppositeId, done.correctedId!]) {
          await expectPgError(
            run((tx) =>
              tx.update(journalEntries).set({ description: 'x' }).where(eq(journalEntries.id, id)),
            ),
            /permission denied|immutable|cannot|never/i,
          );
          await expectPgError(
            run((tx) => tx.delete(journalLines).where(eq(journalLines.entryId, id))),
            /permission denied|immutable|cannot|never/i,
          );
        }
        await expectPgError(
          run((tx) =>
            tx
              .update(requests)
              .set({ cancels: 'delete' })
              .where(eq(requests.reversesEntryId, e.id)),
          ),
          /cannot change hands|is closed/,
        );
      } finally {
        await pool.end();
      }
    }
  });
});
