import { canOpenPage, HQ_PAGES, type StaffMember } from '@tably/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// "All locations" access: who may give it, what it opens, and that a change counts from the next request.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let second: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  second = (await ok(api('POST', '/locations', owner, { businessId: biz, name: 'Second' }), 201))
    .id;
});

const loc = ORG_A.ids.location;
const biz = ORG_A.ids.business;
const PASSWORD = 'member-password-1';
const api = (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, body?: unknown) =>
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
const add = (name: string, roleKey: string, locationId: string | null, by = owner, extra = {}) =>
  api('POST', '/staff', by, {
    displayName: name,
    roleKey,
    locationId,
    email: `${name.toLowerCase()}@alpha.test`,
    password: PASSWORD,
    ...extra,
  });
async function person(name: string, roleKey: string, locationId: string | null, extra = {}) {
  const m = await ok<StaffMember>(add(name, roleKey, locationId, owner, extra), 201);
  return {
    id: m.membershipId,
    token: await loginAs(ctx.app, `${name.toLowerCase()}@alpha.test`, PASSWORD),
  };
}
const move = (id: string, locationId: string | null, by = owner) =>
  api('PATCH', `/staff/${id}`, by, { locationId });
const pinLogin = (membershipId: string, pin = STAFF_PIN) =>
  ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin },
  });

/** Opens a page in HQ: it is in their sidebar, and the API answers its data. */
async function opens(token: string, key: string) {
  const { membership } = await ok(api('GET', '/me', token));
  const url = key === 'payroll' ? `/businesses/${biz}/payroll` : `/businesses/${biz}/accounts`;
  const shown = canOpenPage(
    HQ_PAGES.find((p) => p.key === key)!,
    membership,
  );
  const status = (await api('GET', url, token)).statusCode;
  expect(status).toBe(shown ? 200 : 403);
  return shown;
}
async function postsEntry(token: string) {
  const { accounts } = await ok(api('GET', `/businesses/${biz}/accounts`, token));
  const id = (code: string) => accounts.find((a: { code: string }) => a.code === code).id;
  const m = await ok(
    api('POST', `/businesses/${biz}/manual-entries`, token, {
      entryDate: '2026-12-20',
      description: 'December cleaning',
      submit: true,
      lines: [
        { accountId: id('6300'), debitMinor: 75_000, creditMinor: 0 },
        { accountId: id('2300'), debitMinor: 0, creditMinor: 75_000 },
      ],
    }),
    201,
  );
  expect(m.status).toBe('posted');
}

describe('what all locations opens', () => {
  it('Finance for a bookkeeper, who posts an entry; not for one at a single location', async () => {
    const books = await person('Bea', 'bookkeeper', null);
    expect(await opens(books.token, 'accounts')).toBe(true);
    expect(await opens(books.token, 'payroll')).toBe(false);
    await postsEntry(books.token);

    const local = await person('Lou', 'bookkeeper', loc);
    expect(await opens(local.token, 'accounts')).toBe(false);
  });

  it('Payroll for a payroll admin', async () => {
    const pat = await person('Pat', 'payroll_admin', null);
    expect(await opens(pat.token, 'payroll')).toBe(true);
    expect(await opens(pat.token, 'accounts')).toBe(false);
    const local = await person('Lou', 'payroll_admin', loc);
    expect(await opens(local.token, 'payroll')).toBe(false);
  });

  it('both for a second owner', async () => {
    const olive = await person('Olive', 'owner', null);
    expect(await opens(olive.token, 'accounts')).toBe(true);
    expect(await opens(olive.token, 'payroll')).toBe(true);
    await postsEntry(olive.token);
  });
});

describe('giving it later', () => {
  it('counts from the next request, both ways, for tokens made before', async () => {
    const books = await person('Bea', 'bookkeeper', loc);
    expect(await opens(books.token, 'accounts')).toBe(false);
    expect(await ok(move(books.id, null))).toMatchObject({
      locationId: null,
      businessId: null,
      locationName: null,
    });
    expect(await opens(books.token, 'accounts')).toBe(true);
    await postsEntry(books.token);

    expect(await ok(move(books.id, second))).toMatchObject({
      locationId: second,
      businessId: biz,
      locationName: 'Second',
    });
    expect(await opens(books.token, 'accounts')).toBe(false);
    const { locations } = await ok(api('GET', '/locations', books.token));
    expect(locations.map((l: { id: string }) => l.id)).toEqual([second]);
  });

  it('needs an HQ login, and ends the PIN, which belongs to one location', async () => {
    await fails(move(ORG_A.ids.staffMembership, null), 409, 'NEEDS_HQ_LOGIN');
    expect((await pinLogin(ORG_A.ids.staffMembership)).statusCode).toBe(200);

    const mo = await person('Mo', 'manager', loc, { pin: '8642' });
    expect((await pinLogin(mo.id, '8642')).statusCode).toBe(200);
    expect(await ok(move(mo.id, null))).toMatchObject({ hasPin: false, hasPassword: true });
    expect((await pinLogin(mo.id, '8642')).statusCode).toBe(401);
  });

  it('ends a tablet session at a location the person no longer works at', async () => {
    const till = (await pinLogin(ORG_A.ids.staffMembership)).json().accessToken;
    await ok(api('GET', `/locations/${loc}/floor`, till));
    await ok(move(ORG_A.ids.staffMembership, second));
    await fails(api('GET', `/locations/${loc}/floor`, till), 401, 'SESSION_ENDED');
  });

  it('refuses a location of another organisation, and a place where they already are', async () => {
    const mo = await person('Mo', 'manager', loc);
    await fails(move(mo.id, ORG_B.ids.location), 404, 'NOT_FOUND');
    const again = await ok<StaffMember>(add('Mo', 'manager', second), 201);
    await fails(move(again.membershipId, loc), 409, 'ALREADY_MEMBER');
  });
});

describe('who may give it', () => {
  it('only somebody with all locations: not a manager of one, to others or themselves', async () => {
    const mia = await person('Mia', 'manager', loc);
    const lou = await person('Lou', 'staff', loc);
    await fails(add('Zed', 'staff', null, mia.token), 403, 'OUT_OF_SCOPE');
    await fails(move(lou.id, null, mia.token), 403, 'OUT_OF_SCOPE');
    await fails(move(lou.id, second, mia.token), 403, 'OUT_OF_SCOPE');
    expect((await move(mia.id, null, mia.token)).statusCode).toBeGreaterThanOrEqual(400);
    const { staff } = await ok(api('GET', '/staff', owner));
    for (const m of staff.filter((s: StaffMember) => [mia.id, lou.id].includes(s.membershipId)))
      expect(m.locationId).toBe(loc);
  });

  it('never more access than one’s own', async () => {
    const max = await person('Max', 'manager', null);
    for (const role of ['bookkeeper', 'payroll_admin', 'owner'])
      await fails(add('Zed', role, null, max.token), 403, 'BEYOND_YOUR_ACCESS');
    const books = await person('Bea', 'bookkeeper', loc);
    await fails(move(books.id, null, max.token), 403, 'BEYOND_YOUR_ACCESS');
    const zoe = await ok<StaffMember>(add('Zoe', 'manager', null, max.token), 201);
    expect(zoe.locationId).toBeNull();
  });

  it('nobody changes their own, so an owner cannot lock everyone out', async () => {
    await fails(move(ORG_A.ids.ownerMembership, loc), 400, 'CANNOT_CHANGE_OWN_LOCATIONS');
    // Sent back unchanged with the rest of the form, it is no change.
    await ok(
      api('PATCH', `/staff/${ORG_A.ids.ownerMembership}`, owner, {
        displayName: 'Alice A',
        locationId: null,
      }),
    );
  });
});

describe('the staff list', () => {
  it('shows people with all locations beside a location’s own, but not to its manager', async () => {
    await person('Bea', 'bookkeeper', null);
    const mia = await person('Mia', 'manager', second);
    const names = async (token: string, locationId: string) =>
      (await ok(api('GET', `/staff?locationId=${locationId}`, token))).staff.map(
        (s: StaffMember) => s.displayName,
      );
    expect(await names(owner, second)).toEqual(['Alice Alpha', 'Bea', 'Mia']);
    expect(await names(mia.token, second)).toEqual(['Mia']);
  });
});
