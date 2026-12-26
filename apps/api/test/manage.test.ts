import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });

const newManager = async (email = 'mgr@alpha.test') => {
  const res = await api('POST', '/staff', owner, {
    displayName: 'Mia Manager',
    roleKey: 'manager',
    locationId: ORG_A.ids.location,
    email,
    password: 'manager-password-1',
    pin: '1357',
  });
  expect(res.statusCode).toBe(201);
  return res.json();
};

describe('locations', () => {
  it('lists only the caller’s organisation', async () => {
    const res = await api('GET', '/locations', owner);
    expect(res.statusCode).toBe(200);
    expect(res.json().locations.map((l: { name: string }) => l.name)).toEqual(['Alpha High St']);
    const biz = await api('GET', '/businesses', owner);
    expect(biz.json().businesses.map((b: { name: string }) => b.name)).toEqual(['Alpha Bistro']);
  });

  it('creates and updates a location', async () => {
    const created = await api('POST', '/locations', owner, {
      businessId: ORG_A.ids.business,
      name: 'Alpha Quay',
      city: 'London',
      dayRolloverHour: 5,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      name: 'Alpha Quay',
      timezone: 'Europe/London',
      dayRolloverHour: 5,
      businessName: 'Alpha Bistro',
    });

    const patched = await api('PATCH', `/locations/${created.json().id}`, owner, {
      name: 'Alpha Wharf',
      postcode: 'E14 5AB',
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({
      name: 'Alpha Wharf',
      postcode: 'E14 5AB',
      city: 'London',
    });
  });

  it('rejects unknown time zones and out-of-range rollover hours', async () => {
    const base = { businessId: ORG_A.ids.business, name: 'X' };
    expect(
      (await api('POST', '/locations', owner, { ...base, timezone: 'Mars/Olympus' })).statusCode,
    ).toBe(400);
    expect(
      (await api('POST', '/locations', owner, { ...base, dayRolloverHour: 20 })).statusCode,
    ).toBe(400);
  });

  it('cannot create in, or touch, another organisation', async () => {
    const intoB = await api('POST', '/locations', owner, {
      businessId: ORG_B.ids.business,
      name: 'Sneaky',
    });
    expect(intoB.statusCode).toBe(404);
    const patchB = await api('PATCH', `/locations/${ORG_B.ids.location}`, owner, {
      name: 'Hijacked',
    });
    expect(patchB.statusCode).toBe(404);
  });

  it('needs the location:manage permission', async () => {
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    const staffToken = pin.json().accessToken;
    expect(
      (
        await api('POST', '/locations', staffToken, {
          businessId: ORG_A.ids.business,
          name: 'Nope',
        })
      ).statusCode,
    ).toBe(403);
    expect((await api('GET', '/staff', staffToken)).statusCode).toBe(403);
  });
});

describe('staff', () => {
  it('creates a PIN-only staff member who can then sign in on the terminal', async () => {
    const res = await api('POST', '/staff', owner, {
      displayName: 'Pat Waiter',
      roleKey: 'staff',
      locationId: ORG_A.ids.location,
      pin: '8642',
    });
    expect(res.statusCode).toBe(201);
    const pat = res.json();
    expect(pat).toMatchObject({
      displayName: 'Pat Waiter',
      roleKey: 'staff',
      hasPin: true,
      hasPassword: false,
      email: null,
    });

    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: pat.membershipId, pin: '8642' },
    });
    expect(login.statusCode).toBe(200);
  });

  it('creates an HQ user with email and password who can sign in', async () => {
    await newManager();
    const token = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
    const me = await api('GET', '/me', token);
    expect(me.json().membership).toMatchObject({ role: 'manager', locationId: ORG_A.ids.location });
  });

  it('validates the request', async () => {
    const base = { displayName: 'X', roleKey: 'staff', locationId: ORG_A.ids.location };
    expect((await api('POST', '/staff', owner, base)).statusCode).toBe(400); // no PIN or login
    expect((await api('POST', '/staff', owner, { ...base, pin: '12' })).statusCode).toBe(400);
    expect((await api('POST', '/staff', owner, { ...base, email: 'a@b.test' })).statusCode).toBe(
      400,
    ); // no password
    expect(
      (await api('POST', '/staff', owner, { displayName: 'X', roleKey: 'staff', pin: '1234' }))
        .statusCode,
    ).toBe(400); // PIN needs a location
  });

  it('reports a duplicate membership as 409', async () => {
    await newManager();
    const again = await api('POST', '/staff', owner, {
      displayName: 'Mia Again',
      roleKey: 'manager',
      locationId: ORG_A.ids.location,
      email: 'mgr@alpha.test',
      password: 'manager-password-1',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('ALREADY_MEMBER');
  });

  it('lists staff, filterable by location', async () => {
    const all = await api('GET', '/staff', owner);
    expect(
      all
        .json()
        .staff.map((s: { displayName: string }) => s.displayName)
        .sort(),
    ).toEqual(['Alice Alpha', 'Mia Manager', 'Sam Alpha']);
    const here = await api('GET', `/staff?locationId=${ORG_A.ids.location}`, owner);
    expect(
      here
        .json()
        .staff.map((s: { displayName: string }) => s.displayName)
        .sort(),
      // The owner has all locations, so this one too.
    ).toEqual(['Alice Alpha', 'Mia Manager', 'Sam Alpha']);
  });

  it('resets a PIN, and unlocks a locked one', async () => {
    const attempt = (pin: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin },
      });
    for (let i = 0; i < 5; i++) await attempt('0000');
    expect((await attempt(STAFF_PIN)).statusCode).toBe(423);

    const listed = await api('GET', '/staff', owner);
    const sam = listed
      .json()
      .staff.find((s: { displayName: string }) => s.displayName === 'Sam Alpha');
    expect(sam.pinLockedUntil).not.toBeNull();

    const reset = await api('POST', `/staff/${ORG_A.ids.staffMembership}/reset-pin`, owner, {
      pin: '9753',
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().pinLockedUntil).toBeNull();
    expect((await attempt(STAFF_PIN)).statusCode).toBe(401); // old PIN is gone
    expect((await attempt('9753')).statusCode).toBe(200);
  });

  it('deactivated staff can no longer sign in', async () => {
    const res = await api('PATCH', `/staff/${ORG_A.ids.staffMembership}`, owner, {
      isActive: false,
    });
    expect(res.json().isActive).toBe(false);
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    expect(login.statusCode).toBe(401);
    const staff = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/staff',
      headers: { 'x-device-token': ORG_A.deviceToken },
    });
    // Only the manager is left on the terminal.
    expect(staff.json().staff.map((s: { displayName: string }) => s.displayName)).toEqual([
      'Mia Manager',
    ]);
  });

  it('cannot deactivate yourself', async () => {
    const res = await api('PATCH', `/staff/${ORG_A.ids.ownerMembership}`, owner, {
      isActive: false,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('CANNOT_DEACTIVATE_SELF');
  });

  it('cannot reach another organisation’s staff', async () => {
    expect(
      (await api('PATCH', `/staff/${ORG_B.ids.staffMembership}`, owner, { displayName: 'Hax' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await api('POST', `/staff/${ORG_B.ids.staffMembership}/reset-pin`, owner, { pin: '1111' }))
        .statusCode,
    ).toBe(404);
  });

  it('a location manager is limited to their location and cannot mint owners', async () => {
    await newManager();
    const mgr = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
    const other = await api('POST', '/locations', owner, {
      businessId: ORG_A.ids.business,
      name: 'Second Site',
    });
    const otherId = other.json().id;

    expect((await api('GET', '/locations', mgr)).json().locations).toHaveLength(1);
    const forOther = await api('POST', '/staff', mgr, {
      displayName: 'Z',
      roleKey: 'staff',
      locationId: otherId,
      pin: '1234',
    });
    expect(forOther.statusCode).toBe(403);
    const makeOwner = await api('POST', '/staff', mgr, {
      displayName: 'Z',
      roleKey: 'owner',
      locationId: ORG_A.ids.location,
      pin: '1234',
    });
    expect(makeOwner.statusCode).toBe(403);
    const orgWide = await api('POST', '/staff', mgr, {
      displayName: 'Z',
      roleKey: 'staff',
      email: 'z@alpha.test',
      password: 'a-long-password',
    });
    expect(orgWide.statusCode).toBe(403);
    // ...but can manage their own location’s staff
    const ok = await api('POST', '/staff', mgr, {
      displayName: 'Zed',
      roleKey: 'staff',
      locationId: ORG_A.ids.location,
      pin: '2468',
    });
    expect(ok.statusCode).toBe(201);
    // and cannot see the owner (org-wide) in their staff list
    const names = (await api('GET', '/staff', mgr))
      .json()
      .staff.map((s: { displayName: string }) => s.displayName);
    expect(names).not.toContain('Alice Alpha');
  });
});

describe('device pairing', () => {
  const pairingCode = async (kind: 'terminal' | 'kds' = 'terminal') => {
    const res = await api('POST', '/devices/pairing-codes', owner, {
      locationId: ORG_A.ids.location,
      kind,
      name: 'Bar tablet',
    });
    expect(res.statusCode).toBe(201);
    return res.json().code as string;
  };
  const pair = (code: string) =>
    ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } });

  it('pairs a device with a one-time code and the token then works', async () => {
    const code = await pairingCode();
    expect(code).toMatch(/^\d{6}$/);
    const res = await pair(code);
    expect(res.statusCode).toBe(200);
    const { deviceToken, device } = res.json();
    expect(device).toMatchObject({
      name: 'Bar tablet',
      kind: 'terminal',
      locationId: ORG_A.ids.location,
      orgId: ORG_A.ids.org,
    });

    const staff = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/staff',
      headers: { 'x-device-token': deviceToken },
    });
    expect(staff.statusCode).toBe(200);

    // codes are single-use
    expect((await pair(code)).statusCode).toBe(404);
  });

  it('rejects wrong and malformed codes', async () => {
    expect((await pair('000000')).statusCode).toBe(404);
    expect(
      (
        await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/devices/pair',
          payload: { code: 'abc' },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('rejects an expired code', async () => {
    const code = await pairingCode();
    const { db, pool } = (await import('../src/db')).createDb(process.env.DATABASE_OWNER_URL!);
    await db.execute(
      (await import('drizzle-orm'))
        .sql`update device_pairing_codes set expires_at = now() - interval '1 minute'`,
    );
    await pool.end();
    expect((await pair(code)).statusCode).toBe(404);
  });

  it('lists devices and revokes them', async () => {
    const { deviceToken, device } = (await pair(await pairingCode('kds'))).json();
    const listed = (await api('GET', '/devices', owner)).json().devices;
    expect(listed.map((d: { name: string }) => d.name).sort()).toEqual([
      'Bar tablet',
      'Terminal 1',
    ]);
    expect(listed.find((d: { id: string }) => d.id === device.id)).toMatchObject({
      kind: 'kds',
      locationName: 'Alpha High St',
      revokedAt: null,
    });

    expect((await api('DELETE', `/devices/${device.id}`, owner)).statusCode).toBe(204);
    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/staff',
      headers: { 'x-device-token': deviceToken },
    });
    expect(after.statusCode).toBe(401);
  });

  it('cannot pair into, list or revoke another organisation’s devices', async () => {
    const intoB = await api('POST', '/devices/pairing-codes', owner, {
      locationId: ORG_B.ids.location,
      kind: 'terminal',
      name: 'x',
    });
    expect(intoB.statusCode).toBe(404);
    expect((await api('DELETE', `/devices/${ORG_B.ids.device}`, owner)).statusCode).toBe(404);
  });
});

describe('switch organisation', () => {
  it('refuses organisations the user does not belong to', async () => {
    const res = await api('POST', '/auth/switch-org', owner, { orgId: ORG_B.ids.org });
    expect(res.statusCode).toBe(403);
  });

  it('issues new tokens for an organisation the user belongs to', async () => {
    const res = await api('POST', '/auth/switch-org', owner, { orgId: ORG_A.ids.org });
    expect(res.statusCode).toBe(200);
    expect(res.json().orgId).toBe(ORG_A.ids.org);
  });
});

describe('business settings', () => {
  it('is US dollars, with a name and tax number the owner can edit', async () => {
    const list = await api('GET', '/businesses', owner);
    expect(list.json().businesses[0]).toMatchObject({
      name: 'Alpha Bistro',
      currency: 'USD',
      countryCode: 'US',
      taxNumber: null,
    });
    const patched = await api('PATCH', `/businesses/${ORG_A.ids.business}`, owner, {
      name: 'Alpha Bistro & Bar',
      taxNumber: '12-3456789',
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({
      name: 'Alpha Bistro & Bar',
      taxNumber: '12-3456789',
      currency: 'USD',
    });
  });

  it('has a default tax rate the owner chooses; adding a rate never changes it', async () => {
    const rate = async (name: string, ratePpm: number) =>
      (
        await api('POST', `/businesses/${ORG_A.ids.business}/tax-categories`, owner, {
          name,
          ratePpm,
        })
      ).json().id as string;
    const choose = (defaultTaxCategoryId: string | null) =>
      api('PATCH', `/businesses/${ORG_A.ids.business}`, owner, { defaultTaxCategoryId });
    const current = async () => {
      const mine = (await api('GET', '/businesses', owner)).json().businesses[0];
      const menu = (await api('GET', `/businesses/${ORG_A.ids.business}/menu`, owner)).json();
      expect(menu.defaultTaxCategoryId).toBe(mine.defaultTaxCategoryId);
      return mine.defaultTaxCategoryId;
    };
    expect(await current()).toBeNull();
    const standard = await rate('Standard', 88_750);
    expect(await current()).toBe(standard); // the first one
    const alcohol = await rate('Alcohol', 10_000); // lower, and first by name
    expect(await current()).toBe(standard);

    const chosen = await choose(alcohol);
    expect(chosen.statusCode, chosen.body).toBe(200);
    expect(await current()).toBe(alcohol);
    await rate('A new one', 0);
    expect(await current()).toBe(alcohol);
    // Another setting leaves it alone.
    await api('PATCH', `/businesses/${ORG_A.ids.business}`, owner, { name: 'Alpha Bistro' });
    expect(await current()).toBe(alcohol);

    const archive = (id: string) =>
      api('PATCH', `/tax-categories/${id}`, owner, { isActive: false });
    const refused = await archive(alcohol);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('DEFAULT_TAX_RATE');
    expect((await archive(standard)).statusCode).toBe(200);
    // Only an active rate of this business.
    expect((await choose(standard)).statusCode).toBe(400);
    expect((await choose(ORG_B.ids.business)).statusCode).toBe(400);
    expect(await current()).toBe(alcohol);
  });

  it('cannot change the currency, and needs business:manage', async () => {
    const res = await api('PATCH', `/businesses/${ORG_A.ids.business}`, owner, { currency: 'GBP' });
    // unknown keys are ignored: the currency stays USD
    expect(res.json().currency).toBe('USD');
    const mgr = await newManager();
    const asMgr = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
    expect(mgr.displayName).toBe('Mia Manager');
    expect(
      (await api('PATCH', `/businesses/${ORG_A.ids.business}`, asMgr, { name: 'Mine now' }))
        .statusCode,
    ).toBe(403);
  });

  it('keeps businesses of other organisations out of reach', async () => {
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect(
      (await api('PATCH', `/businesses/${ORG_A.ids.business}`, other, { name: 'Hijack' }))
        .statusCode,
    ).toBe(404);
  });
});
