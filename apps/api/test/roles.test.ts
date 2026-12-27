import { schema } from '@tably/db/pg';
import { newId, PERMISSIONS, type RolesPage, type StaffListItem } from '@tably/domain';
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
  STAFF_PIN,
} from './helpers';

// Roles owners make by copying one of the five: who may make and give them, and that the server reads them live. Then
// asking for leave on the terminal.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const app = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await app.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

const loc = ORG_A.ids.location;
const biz = ORG_A.ids.business;
const PASSWORD = 'member-password-1';
const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  token: string,
  body?: unknown,
) =>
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
const page = (token = owner) => ok<RolesPage>(api('GET', '/roles', token));
const make = (name: string, copyOf: string, permissions: string[], token = owner) =>
  api('POST', '/roles', token, { name, copyOf, permissions });
async function person(name: string, roleKey: string, by = owner, locationId: string | null = loc) {
  const email = `${name.toLowerCase()}@alpha.test`;
  const m = await ok(
    api('POST', '/staff', by, {
      displayName: name,
      roleKey,
      locationId,
      email,
      password: PASSWORD,
    }),
    201,
  );
  return { id: m.membershipId as string, token: await loginAs(ctx.app, email, PASSWORD) };
}
async function pinIn(membershipId: string = ORG_A.ids.staffMembership) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin: STAFF_PIN },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accessToken as string;
}

describe('making roles', () => {
  it('copies one of the five, with what each choice needs, and lists them with who has them', async () => {
    const made = await ok(make('Stock keeper', 'staff', ['pos:use', 'inventory:count']), 201);
    await person('Ines', made.key);
    const { roles, canEdit } = await page();
    expect(canEdit).toBe(true);
    expect(roles.map((r) => r.name)).toEqual([
      'Owner',
      'Manager',
      'Staff',
      'Bookkeeper',
      'Payroll admin',
      'Stock keeper',
    ]);
    expect(roles.at(-1)).toMatchObject({
      isSystem: false,
      copiedFrom: 'Staff',
      permissions: ['pos:use', 'inventory:view', 'inventory:count'],
      people: 1,
      canGive: true,
      updatedByName: ORG_A.ownerName,
    });
  });

  it('never changes the five, and no other role makes an owner', async () => {
    const { roles } = await page();
    for (const r of roles) {
      await fails(
        api('PUT', `/roles/${r.id}`, owner, { name: 'Mine', permissions: ['pos:use'] }),
        409,
        'SYSTEM_ROLE',
      );
      await fails(api('DELETE', `/roles/${r.id}`, owner), 409, 'SYSTEM_ROLE');
    }
    await fails(make('Boss', 'owner', [...PERMISSIONS]), 403, 'BEYOND_YOUR_ACCESS');
    // A copy of Owner may do everything else, and is still not an owner.
    const deputy = await ok(
      make(
        'Deputy',
        'owner',
        PERMISSIONS.filter((p) => p !== 'org:manage'),
      ),
      201,
    );
    const dee = await person('Dee', deputy.key, owner, null);
    await fails(make('Own', 'staff', ['pos:use'], dee.token), 403, 'OWNERS_ONLY');
    await fails(
      api('PATCH', `/staff/${dee.id}`, dee.token, { roleKey: 'owner' }),
      403,
      'BEYOND_YOUR_ACCESS',
    );
    await fails(
      api('PATCH', `/staff/${ORG_A.ids.ownerMembership}`, dee.token, { displayName: 'Nobody' }),
      403,
      'BEYOND_YOUR_ACCESS',
    );
  });

  it('is for owners only, needs a free name, and a role in use stays', async () => {
    const mia = await person('Mia', 'manager', owner, null);
    await fails(make('Mine', 'staff', ['pos:use'], mia.token), 403, 'OWNERS_ONLY');
    // An owner of one location only: roles belong to all of them.
    const olga = await person('Olga', 'owner');
    await fails(make('Mine', 'staff', ['pos:use'], olga.token), 403, 'OWNERS_ONLY');
    await fails(make('manager', 'staff', ['pos:use']), 409, 'NAME_TAKEN');
    await fails(make('Nothing', 'staff', []), 400, 'VALIDATION_ERROR');
    const host = await ok(make('Host', 'staff', ['pos:use']), 201);
    const hal = await person('Hal', host.key);
    await fails(api('DELETE', `/roles/${host.id}`, owner), 409, 'ROLE_IN_USE');
    await ok(api('PATCH', `/staff/${hal.id}`, owner, { roleKey: 'staff' }));
    await ok(api('DELETE', `/roles/${host.id}`, owner));
    // Another organisation's role does not exist here.
    const bob = await loginAs(ctx.app, ORG_B.ownerEmail);
    const theirs = await ok(make('Theirs', 'staff', ['pos:use'], bob), 201);
    await fails(
      api('PUT', `/roles/${theirs.id}`, owner, { name: 'Mine', permissions: ['pos:use'] }),
      404,
      'NOT_FOUND',
    );
    await fails(
      api('POST', '/staff', owner, {
        displayName: 'X',
        roleKey: theirs.key,
        locationId: loc,
        pin: '9999',
      }),
      404,
      'NOT_FOUND',
    );
  });

  it('is refused by the database too', async () => {
    const run = (values: Partial<typeof schema.roles.$inferInsert>) =>
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.insert(schema.roles).values({
          orgId: ORG_A.ids.org,
          key: `custom-${newId()}`,
          name: 'Odd',
          ...values,
        }),
      );
    await expectPgError(run({ permissions: ['org:manage'] }), /only the Owner role is an owner/);
    await expectPgError(run({ isSystem: true }), /only Tably makes its own roles/);
    await expectPgError(run({ key: 'chef' }), /only Tably makes its own roles/);
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.update(schema.roles).set({ permissions: [] }).where(eq(schema.roles.key, 'owner')),
      ),
      /does not change/,
    );
  });
});

describe('giving roles', () => {
  it('never gives, or touches somebody with, more access than one has', async () => {
    const hiring = await ok(
      make('Hiring', 'manager', ['staff:manage', 'pos:use', 'tables:answer', 'payments:take']),
      201,
    );
    const hugo = await person('Hugo', hiring.key);
    const mia = await person('Mia', 'manager');
    const { roles } = await page(hugo.token);
    expect(roles.filter((r) => r.canGive).map((r) => r.name)).toEqual(['Staff', 'Hiring']);
    const nina = await person('Nina', 'staff', hugo.token);
    for (const roleKey of ['manager', 'owner', 'bookkeeper', 'payroll_admin']) {
      await fails(
        api('PATCH', `/staff/${nina.id}`, hugo.token, { roleKey }),
        403,
        'BEYOND_YOUR_ACCESS',
      );
      await fails(
        api('POST', '/staff', hugo.token, {
          displayName: 'Y',
          roleKey,
          locationId: loc,
          pin: '9999',
        }),
        403,
        'BEYOND_YOUR_ACCESS',
      );
    }
    // Nor themselves, nor by setting a PIN to sign in with as somebody who may do more.
    await fails(
      api('PATCH', `/staff/${hugo.id}`, hugo.token, { roleKey: 'manager' }),
      403,
      'BEYOND_YOUR_ACCESS',
    );
    await fails(
      api('POST', `/staff/${mia.id}/reset-pin`, hugo.token, { pin: '9999' }),
      403,
      'BEYOND_YOUR_ACCESS',
    );
    await fails(
      api('PATCH', `/staff/${mia.id}`, hugo.token, { isActive: false }),
      403,
      'BEYOND_YOUR_ACCESS',
    );
    // A role widened later is out of reach from then on.
    const host = await ok(make('Host', 'staff', ['pos:use']), 201);
    await ok(api('PATCH', `/staff/${nina.id}`, hugo.token, { roleKey: host.key }));
    await ok(
      api('PUT', `/roles/${host.id}`, owner, {
        name: 'Host',
        permissions: ['pos:use', 'reports:read'],
      }),
    );
    await fails(
      api('POST', `/staff/${nina.id}/reset-pin`, hugo.token, { pin: '9999' }),
      403,
      'BEYOND_YOUR_ACCESS',
    );
  });
});

describe('a role in use', () => {
  it('counts from the next request, for HQ and the terminal, and removed people are out at once', async () => {
    const role = await ok(
      make('Reports', 'staff', ['pos:use', 'payments:take', 'reports:read']),
      201,
    );
    const rita = await person('Rita', role.key);
    const report = `/businesses/${biz}/sales-summary?from=2026-12-01&to=2026-12-02&locationId=${loc}`;
    await ok(api('GET', report, rita.token));
    await ok(api('PATCH', `/staff/${ORG_A.ids.staffMembership}`, owner, { roleKey: role.key }));
    const till = await pinIn();
    const floor = `/locations/${loc}/floor`;
    await ok(api('GET', floor, till));

    await ok(
      api('PUT', `/roles/${role.id}`, owner, {
        name: 'Reports',
        permissions: ['kds:use', 'inventory:view'],
      }),
    );
    await fails(api('GET', report, rita.token), 403, 'MISSING_PERMISSION');
    await fails(api('GET', floor, till), 403, 'MISSING_PERMISSION');
    const me = await ok(api('GET', '/me', rita.token));
    expect(me.membership.permissions).toEqual(['kds:use', 'inventory:view']);

    await ok(api('PATCH', `/staff/${rita.id}`, owner, { isActive: false }));
    await fails(api('GET', '/me', rita.token), 401, 'SESSION_ENDED');
  });

  it('takes payments only when it may, and says on the tablet whose PIN approves what', async () => {
    const waiter = await ok(make('Waiter', 'staff', ['pos:use', 'orders:discount']), 201);
    await ok(api('PATCH', `/staff/${ORG_A.ids.staffMembership}`, owner, { roleKey: waiter.key }));
    const till = await pinIn();
    const order = await ok(
      api('POST', '/orders', till, { locationId: loc, type: 'takeaway' }),
      201,
    );
    await fails(
      api('POST', `/orders/${order.id}/payments`, till, {
        method: 'card',
        amountMinor: 100,
        tipMinor: 0,
        version: order.version,
      }),
      403,
      'MISSING_PERMISSION',
    );
    const res = await ctx.app.inject({
      url: '/api/v1/terminal/staff',
      headers: { 'x-device-token': ORG_A.deviceToken },
    });
    const { staff } = res.json() as { staff: StaffListItem[] };
    expect(staff.find((s) => s.membershipId === ORG_A.ids.staffMembership)).toMatchObject({
      roleName: 'Waiter',
      canApprove: false,
      approves: ['orders:discount'],
    });
  });
});

describe('leave asked for on the terminal', () => {
  const H = 3_600;
  const policy = (body: Record<string, unknown>) =>
    ok(api('POST', `/businesses/${biz}/leave-policies`, owner, body), 201);

  it('waits for a manager in HQ like any other, once, and shows only one’s own', async () => {
    const unpaid = await policy({ name: 'Unpaid', kind: 'unpaid', trackedBy: 'none' });
    const pto = await policy({
      name: 'Paid time off',
      kind: 'pto',
      trackedBy: 'tably',
      yearlyGrantSeconds: 8 * H,
    });
    const till = await pinIn();
    const body = {
      id: newId(),
      policyId: unpaid.id,
      startsOn: '2027-02-01',
      endsOn: '2027-02-02',
      seconds: 16 * H,
      note: 'Family visit',
    };
    await ok(
      api('POST', `/locations/${loc}/rota-shifts`, owner, {
        membershipId: ORG_A.ids.staffMembership,
        jobRoleId: null,
        startsAt: '2027-02-01T16:00:00.000Z',
        endsAt: '2027-02-02T00:00:00.000Z',
        breakMinutes: 30,
      }),
      201,
    );
    const before = await ok(
      api('GET', '/terminal/leave?startsOn=2027-02-01&endsOn=2027-02-02', till),
    );
    expect(before.rota).toEqual({ shifts: 1, seconds: 7.5 * H });
    expect(before.policies).toMatchObject([
      { name: 'Paid time off', kind: 'pto' },
      { name: 'Unpaid', availableSeconds: null },
    ]);
    await ok(api('POST', '/terminal/leave-requests', till, body), 201);
    const again = await ok(api('POST', '/terminal/leave-requests', till, body), 201);
    expect(again.requests).toMatchObject([
      { id: body.id, policyName: 'Unpaid', status: 'pending', seconds: 16 * H },
    ]);
    await fails(
      api('POST', '/terminal/leave-requests', till, { ...body, id: newId() }),
      409,
      'LEAVE_OVERLAPS',
    );
    await fails(
      api('POST', '/terminal/leave-requests', till, {
        ...body,
        id: newId(),
        policyId: pto.id,
        startsOn: '2027-03-01',
        endsOn: '2027-03-30',
        seconds: 200 * H,
      }),
      409,
      'NOT_ENOUGH_LEAVE',
    );
    const { pending } = await ok(api('GET', `/locations/${loc}/leave`, owner));
    expect(pending).toMatchObject([
      { id: body.id, requestedByName: ORG_A.staffName, note: 'Family visit', clashes: 1 },
    ]);
    await ok(
      api('POST', `/leave-requests/${body.id}/reject`, owner, { reason: 'Too busy that week' }),
    );
    const after = await ok(api('GET', '/terminal/leave', till));
    expect(after.requests).toMatchObject([
      { status: 'rejected', rejectReason: 'Too busy that week' },
    ]);
    // Not from an HQ sign-in, and not with a body naming somebody else.
    await fails(api('GET', '/terminal/leave', owner), 403, 'NOT_ON_TERMINAL');
    const other = await person('Nina', 'staff');
    await ok(
      api('POST', '/terminal/leave-requests', till, {
        ...body,
        id: newId(),
        membershipId: other.id,
      }),
      201,
    );
    const list = await ok(api('GET', `/locations/${loc}/leave`, owner));
    expect(list.pending.map((p: { membershipId: string }) => p.membershipId)).toEqual([
      ORG_A.ids.staffMembership,
    ]);
  });
});
