import { schema } from '@tably/db/pg';
import { and, eq, sql } from 'drizzle-orm';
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
const owners = createDb(process.env.DATABASE_OWNER_URL!);
/** The app's own role (RLS and grants apply), for what the database itself refuses. */
const app = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await app.pool.end();
});

type Method = 'GET' | 'POST' | 'PUT';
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
const sam = ORG_A.ids.staffMembership;
const H = 3_600_000;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

async function giveRole(name: string, rateMinor = 1_250) {
  const role = await ok(
    api('POST', `/businesses/${biz}/job-roles`, owner, { name, defaultRateMinor: rateMinor }),
    201,
  );
  await ok(
    api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
      jobRoleId: role.id,
      rateMinor,
      validFrom: '2026-01-01',
    }),
    201,
  );
  return role.id as string;
}

/** A shift as the clock would have written it (the location is in New York: UTC-5 in December). */
async function shift(
  day: string,
  startUtcHour: number,
  hours: number | null,
  jobRoleId: string | null,
  membershipId = sam,
) {
  const inAt = new Date(`${day}T${String(startUtcHour).padStart(2, '0')}:00:00Z`);
  const [row] = await owners.db
    .insert(schema.timeEntries)
    .values({
      orgId: ORG_A.ids.org,
      businessId: biz,
      locationId: loc,
      membershipId,
      jobRoleId,
      tradingDay: day,
      clockedInAt: inAt,
      clockedOutAt: hours === null ? null : new Date(inAt.getTime() + hours * H),
      source: 'terminal',
    })
    .returning();
  return row!;
}

const period = (startsOn = '2026-12-14', endsOn = '2026-12-20', payDate = '2026-12-24') =>
  ok(api('POST', `/businesses/${biz}/pay-periods`, owner, { startsOn, endsOn, payDate }), 201);

describe('pay periods', () => {
  it('never overlap, and are added by payroll:run business-wide', async () => {
    const first = await period();
    expect(first).toMatchObject({ startsOn: '2026-12-14', status: 'open' });
    await fails(
      api('POST', `/businesses/${biz}/pay-periods`, owner, {
        startsOn: '2026-12-20',
        endsOn: '2026-12-26',
        payDate: '2026-12-31',
      }),
      409,
      'PERIOD_OVERLAPS',
    );
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: sam, pin: STAFF_PIN },
    });
    const staff = pin.json().accessToken as string;
    await fails(
      api('POST', `/businesses/${biz}/pay-periods`, staff, {
        startsOn: '2026-12-21',
        endsOn: '2026-12-27',
        payDate: '2026-12-31',
      }),
      403,
      'FORBIDDEN',
    );
    const list = await ok(api('GET', `/businesses/${biz}/pay-periods`, owner));
    expect(list.periods).toHaveLength(1);
  });
});

describe('timesheets', () => {
  it('split the time past 40 hours in a workweek as overtime and estimate gross pay', async () => {
    const server = await giveRole('Server', 1_250);
    // Monday to Friday, 9 hours each (14:00-23:00 UTC = 9 am to 6 pm in New York).
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'])
      await shift(d, 14, 9, server);
    const p = await period();
    const sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, owner));
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]).toMatchObject({
      name: ORG_A.staffName,
      shifts: 5,
      workedSeconds: 45 * 3600,
      regularSeconds: 40 * 3600,
      overtimeSeconds: 5 * 3600,
      // 40 h at $12.50 and 5 h at $18.75.
      grossMinor: 40 * 1_250 + 5 * 1_875,
      missedBreaks: 5,
      status: 'missed_break',
    });
    expect(sheet.totals).toMatchObject({ workedSeconds: 45 * 3600, grossMinor: 59_375 });
    // No state set: HQ asks for one (the overtime rules depend on it).
    expect(sheet.warnings.join(' ')).toMatch(/Set the state/);

    // The person's page splits each shift: the fifth one holds the overtime.
    const person = await ok(
      api('GET', `/locations/${loc}/timesheets/${sam}?periodId=${p.id}`, owner),
    );
    expect(person.entries.map((e: { overtimeSeconds: number }) => e.overtimeSeconds)).toEqual([
      0,
      0,
      0,
      0,
      5 * 3600,
    ]);
    expect(person.entries[0].checks).toContain('No break in a long shift');
  });

  it('close a forgotten clock-in with a reason, keeping the original times and who changed it', async () => {
    const server = await giveRole('Server');
    const left = await shift('2026-12-18', 21, null, server);
    const p = await period();
    let sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, owner));
    expect(sheet.rows[0]).toMatchObject({ status: 'open_entry', openEntries: 1 });

    const closeAt = '2026-12-19T04:10:00.000Z';
    // A reason is required.
    const bare = await api('POST', `/time-entries/${left.id}/changes`, owner, {
      kind: 'close',
      clockedOutAt: closeAt,
    });
    expect(bare.statusCode).toBe(400);
    const done = await ok(
      api('POST', `/time-entries/${left.id}/changes`, owner, {
        kind: 'close',
        clockedOutAt: closeAt,
        reason: 'Forgot to clock out; closed the bar',
      }),
      201,
    );
    expect(done.change).toMatchObject({
      kind: 'close',
      status: 'applied',
      requestedByName: ORG_A.ownerName,
      decidedByName: ORG_A.ownerName,
      before: { clockedInAt: left.clockedInAt.toISOString(), clockedOutAt: null },
      after: { clockedOutAt: closeAt },
    });
    expect(done.released).toEqual({ replayed: 0, stillHeld: 0 });
    const [row] = await owners.db
      .select()
      .from(schema.timeEntries)
      .where(eq(schema.timeEntries.id, left.id));
    expect(row!.clockedOutAt!.toISOString()).toBe(closeAt);

    // A correction: started half an hour earlier, with a 30 minute break.
    await fails(
      api('POST', `/time-entries/${left.id}/changes`, owner, {
        kind: 'close',
        clockedOutAt: closeAt,
        reason: 'Again',
      }),
      409,
      'NOT_OPEN',
    );
    const corrected = await ok(
      api('POST', `/time-entries/${left.id}/changes`, owner, {
        kind: 'correct',
        clockedInAt: '2026-12-18T20:30:00.000Z',
        clockedOutAt: closeAt,
        breaks: [
          {
            startedAt: '2026-12-19T00:00:00.000Z',
            endedAt: '2026-12-19T00:30:00.000Z',
            paid: false,
          },
        ],
        reason: 'Came in early to set up; took dinner',
      }),
      201,
    );
    expect(corrected.change.before.clockedInAt).toBe(left.clockedInAt.toISOString());
    const person = await ok(
      api('GET', `/locations/${loc}/timesheets/${sam}?periodId=${p.id}`, owner),
    );
    expect(person.entries[0]).toMatchObject({
      clockedInAt: '2026-12-18T20:30:00.000Z',
      workedSeconds: 7 * 3600 + 10 * 60,
    });
    expect(
      person.entries[0].changes.map((c: { kind: string; reason: string }) => [c.kind, c.reason]),
    ).toEqual([
      ['close', 'Forgot to clock out; closed the bar'],
      ['correct', 'Came in early to set up; took dinner'],
    ]);
    sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, owner));
    expect(sheet.rows[0].status).toBe('ready');

    // Breaks outside the shift, overlapping shifts and a clock-out in the future are refused.
    await fails(
      api('POST', `/time-entries/${left.id}/changes`, owner, {
        kind: 'correct',
        clockedOutAt: closeAt,
        breaks: [
          {
            id: person.entries[0].breaks[0].id,
            startedAt: '2026-12-19T05:00:00.000Z',
            endedAt: '2026-12-19T05:30:00.000Z',
          },
        ],
        reason: 'Wrong break',
      }),
      409,
      'BAD_TIMES',
    );
    const other = await shift('2026-12-17', 21, 6, server);
    await fails(
      api('POST', `/time-entries/${other.id}/changes`, owner, {
        kind: 'correct',
        clockedOutAt: '2026-12-18T21:30:00.000Z',
        reason: 'Into the next shift',
      }),
      409,
      'BAD_TIMES',
    );
  });

  it("wait for a manager when the person editing may not approve time, and keep a rejection's reason", async () => {
    const server = await giveRole('Server');
    const left = await shift('2026-12-18', 21, null, server);
    await ok(
      api('POST', '/staff', owner, {
        displayName: 'Mia',
        roleKey: 'manager',
        locationId: loc,
        email: 'mia@alpha.test',
        password: 'member-password-1',
      }),
      201,
    );
    // This org's managers manage staff but do not approve time.
    await owners.db
      .update(schema.roles)
      .set({ permissions: sql`array_remove(${schema.roles.permissions}, 'time:approve')` })
      .where(and(eq(schema.roles.orgId, ORG_A.ids.org), eq(schema.roles.key, 'manager')));
    const mia = await loginAs(ctx.app, 'mia@alpha.test', 'member-password-1');
    const asked = await ok(
      api('POST', `/time-entries/${left.id}/changes`, mia, {
        kind: 'close',
        clockedOutAt: '2026-12-19T04:00:00.000Z',
        reason: 'Sam forgot to clock out',
      }),
      201,
    );
    expect(asked.change).toMatchObject({ status: 'pending', requestedByName: 'Mia' });
    await fails(
      api('POST', `/time-entries/${left.id}/changes`, mia, {
        kind: 'close',
        clockedOutAt: '2026-12-19T04:30:00.000Z',
        reason: 'Again',
      }),
      409,
      'EDIT_WAITING',
    );
    await fails(
      api('POST', `/time-entry-changes/${asked.change.id}/approve`, mia),
      403,
      'MISSING_PERMISSION',
    );
    const p = await period();
    const sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, owner));
    expect(sheet.pending.map((c: { id: string }) => c.id)).toEqual([asked.change.id]);
    // Mia sees the hours and her edit waiting, but neither pay nor an approve button.
    const hers = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, mia));
    expect(hers).toMatchObject({ canApprove: false, canSeePay: false });
    expect(hers.pending).toHaveLength(1);

    // Rejected with a reason: the entry stays open. Asked again and approved: applied as asked.
    const rejected = await ok(
      api('POST', `/time-entry-changes/${asked.change.id}/reject`, owner, {
        reason: 'He left at 11',
      }),
    );
    expect(rejected).toMatchObject({ status: 'rejected', rejectReason: 'He left at 11' });
    const again = await ok(
      api('POST', `/time-entries/${left.id}/changes`, mia, {
        kind: 'close',
        clockedOutAt: '2026-12-19T04:00:00.000Z',
        reason: 'He left at 11 pm',
      }),
      201,
    );
    const approved = await ok(api('POST', `/time-entry-changes/${again.change.id}/approve`, owner));
    expect(approved.change).toMatchObject({ status: 'applied', decidedByName: ORG_A.ownerName });
    await fails(
      api('POST', `/time-entry-changes/${again.change.id}/approve`, owner),
      409,
      'DECIDED',
    );
  });

  it('lock their time once the pay period is approved', async () => {
    const server = await giveRole('Server');
    const open = await shift('2026-12-18', 21, null, server);
    const p = await period();
    await fails(
      api('POST', `/locations/${loc}/timesheets/approve`, owner, {
        periodId: p.id,
        membershipIds: [sam],
      }),
      409,
      'NOT_READY',
    );
    await ok(
      api('POST', `/time-entries/${open.id}/changes`, owner, {
        kind: 'close',
        clockedOutAt: '2026-12-19T02:00:00.000Z',
        reason: 'Forgot to clock out',
      }),
      201,
    );
    await fails(api('POST', `/pay-periods/${p.id}/approve`, owner), 409, 'NOT_READY');
    expect(
      await ok(
        api('POST', `/locations/${loc}/timesheets/approve`, owner, {
          periodId: p.id,
          membershipIds: [sam],
        }),
      ),
    ).toEqual({ approved: 1 });
    let sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, owner));
    expect(sheet.rows[0]).toMatchObject({
      status: 'approved',
      approved: { byName: ORG_A.ownerName },
    });

    // An edit after approving takes the approval away (it is approved again).
    await ok(
      api('POST', `/time-entries/${open.id}/changes`, owner, {
        kind: 'correct',
        clockedOutAt: '2026-12-19T02:30:00.000Z',
        reason: 'Stayed to cash up',
      }),
      201,
    );
    sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, owner));
    expect(sheet.rows[0].status).not.toBe('approved');
    await ok(
      api('POST', `/locations/${loc}/timesheets/approve`, owner, {
        periodId: p.id,
        membershipIds: [sam],
      }),
    );
    const approved = await ok(api('POST', `/pay-periods/${p.id}/approve`, owner));
    expect(approved).toMatchObject({ status: 'approved', approvedByName: ORG_A.ownerName });

    // Locked: no edit, no new time, no new approval; the database refuses it too.
    await fails(
      api('POST', `/time-entries/${open.id}/changes`, owner, {
        kind: 'correct',
        clockedOutAt: '2026-12-19T03:00:00.000Z',
        reason: 'Too late',
      }),
      409,
      'TIMESHEET_LOCKED',
    );
    await expectPgError(shift('2026-12-16', 14, 4, server), /TIMESHEET_LOCKED/);
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.update(schema.payPeriods).set({ status: 'open' }).where(eq(schema.payPeriods.id, p.id)),
      ),
      /only moves forward/,
    );
  });

  it('keep every edit: the entry changes only through one, and edits are never deleted', async () => {
    const server = await giveRole('Server');
    const done = await shift('2026-12-18', 14, 8, server);
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx
          .update(schema.timeEntries)
          .set({ clockedInAt: new Date('2026-12-18T13:00:00Z') })
          .where(eq(schema.timeEntries.id, done.id)),
      ),
      /edited with a reason/,
    );
    const edit = await ok(
      api('POST', `/time-entries/${done.id}/changes`, owner, {
        kind: 'correct',
        clockedInAt: '2026-12-18T13:00:00.000Z',
        clockedOutAt: done.clockedOutAt!.toISOString(),
        reason: 'Opened up early',
      }),
      201,
    );
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.delete(schema.timeEntryChanges).where(eq(schema.timeEntryChanges.id, edit.change.id)),
      ),
      /permission denied|never otherwise changed/,
    );
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx
          .update(schema.timeEntryChanges)
          .set({ reason: 'Something else' })
          .where(eq(schema.timeEntryChanges.id, edit.change.id)),
      ),
      /decided once/,
    );
  });

  it("are never approved by the person whose hours they are, except an owner's, which is recorded", async () => {
    const manager = async (displayName: string, email: string) => {
      const m = await ok(
        api('POST', '/staff', owner, {
          displayName,
          roleKey: 'manager',
          locationId: loc,
          email,
          password: 'member-password-1',
        }),
        201,
      );
      return {
        id: m.membershipId as string,
        token: await loginAs(ctx.app, email, 'member-password-1'),
      };
    };
    const mia = await manager('Mia', 'mia@alpha.test');
    const leo = await manager('Leo', 'leo@alpha.test');
    const p = await period();

    // Mia forgot to clock out. Her own edit waits, even though she approves time.
    const hers = await shift('2026-12-18', 14, null, null, mia.id);
    const asked = await ok(
      api('POST', `/time-entries/${hers.id}/changes`, mia.token, {
        kind: 'close',
        clockedOutAt: '2026-12-18T19:00:00.000Z',
        reason: 'I forgot to clock out',
      }),
      201,
    );
    expect(asked.change).toMatchObject({ status: 'pending', selfApproved: false });
    await fails(
      api('POST', `/time-entry-changes/${asked.change.id}/approve`, mia.token),
      403,
      'OWN_TIME',
    );
    const applied = await ok(
      api('POST', `/time-entry-changes/${asked.change.id}/approve`, leo.token),
    );
    expect(applied.change).toMatchObject({
      status: 'applied',
      decidedByName: 'Leo',
      selfApproved: false,
    });

    // Nor does she approve her own timesheet; Leo does.
    const seen = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, mia.token));
    expect(seen.canApproveOwn).toBe(false);
    expect(
      seen.rows.find((r: { membershipId: string }) => r.membershipId === mia.id),
    ).toMatchObject(
      { isYou: true, status: 'ready' }, // 5 hours: no break needed
    );
    await fails(
      api('POST', `/locations/${loc}/timesheets/approve`, mia.token, {
        periodId: p.id,
        membershipIds: [mia.id],
      }),
      403,
      'OWN_TIME',
    );
    expect(
      await ok(
        api('POST', `/locations/${loc}/timesheets/approve`, leo.token, {
          periodId: p.id,
          membershipIds: [mia.id],
        }),
      ),
    ).toEqual({ approved: 1 });

    // An owner may do both for themselves: applied at once and approved, each marked self-approved on the timesheet.
    const own = await shift('2026-12-19', 14, null, null, ORG_A.ids.ownerMembership);
    const self = await ok(
      api('POST', `/time-entries/${own.id}/changes`, owner, {
        kind: 'close',
        clockedOutAt: '2026-12-19T20:00:00.000Z',
        reason: 'Closed my own shift',
      }),
      201,
    );
    expect(self.change).toMatchObject({ status: 'applied', selfApproved: true });
    await ok(
      api('POST', `/locations/${loc}/timesheets/approve`, owner, {
        periodId: p.id,
        membershipIds: [ORG_A.ids.ownerMembership],
      }),
    );
    const sheet = await ok(
      api(
        'GET',
        `/locations/${loc}/timesheets/${ORG_A.ids.ownerMembership}?periodId=${p.id}`,
        owner,
      ),
    );
    expect(sheet).toMatchObject({ isYou: true, canApproveOwn: true });
    expect(sheet.row.approved).toMatchObject({ byName: ORG_A.ownerName, selfApproved: true });
    expect(sheet.entries[0].changes[0]).toMatchObject({ selfApproved: true });
    // Leo sees it too.
    const all = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${p.id}`, leo.token));
    expect(
      all.rows.find((r: { membershipId: string }) => r.membershipId === ORG_A.ids.ownerMembership)
        .approved,
    ).toMatchObject({ selfApproved: true });

    // The database refuses it too: a manager approving themselves, flagged or not.
    for (const selfApproved of [false, true])
      await expectPgError(
        withTenant(app.db, ORG_A.ids.org, (tx) =>
          tx.insert(schema.timesheetApprovals).values({
            orgId: ORG_A.ids.org,
            payPeriodId: p.id,
            locationId: loc,
            membershipId: leo.id,
            workedSeconds: 0,
            overtimeSeconds: 0,
            approvedByMembershipId: leo.id,
            approvedByName: 'Leo',
            selfApproved,
          }),
        ),
        /OWN_TIME/,
      );
  });
});
