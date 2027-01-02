import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createTestApp, ORG_A, ORG_B, OWNER_PASSWORD, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());
beforeEach(resetDatabase);

const login = (email: string, password: string) =>
  ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });

describe('email + password', () => {
  it('signs in and returns tokens for the user’s organisation', async () => {
    const res = await login('Owner@Alpha.test', OWNER_PASSWORD);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.orgId).toBe(ORG_A.ids.org);
    expect(body.organisations).toEqual([
      { orgId: ORG_A.ids.org, orgName: 'Alpha Group', role: 'owner' },
    ]);
    expect(body.refreshToken.length).toBeGreaterThan(20);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      tokenType: 'user',
      organisation: { id: ORG_A.ids.org, name: 'Alpha Group' },
      membership: { role: 'owner', businessId: null },
    });
  });

  it('rejects a wrong password and an unknown email with the same error', async () => {
    const wrong = await login(ORG_A.ownerEmail, 'wrong-password');
    const unknown = await login('nobody@nowhere.test', 'wrong-password');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('refuses to sign in to an organisation the user does not belong to', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: ORG_A.ownerEmail, password: OWNER_PASSWORD, orgId: ORG_B.ids.org },
    });
    expect(res.statusCode).toBe(403);
  });

  it('validates the request body', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'x' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const first = (await login(ORG_A.ownerEmail, OWNER_PASSWORD)).json();
    const refresh = (token: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        payload: { refreshToken: token },
      });

    const second = await refresh(first.refreshToken);
    expect(second.statusCode).toBe(200);
    const rotated = second.json().refreshToken;
    expect(rotated).not.toBe(first.refreshToken);

    // Replaying the old token is treated as theft: it fails and revokes the whole family.
    const replay = await refresh(first.refreshToken);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('REFRESH_TOKEN_REUSED');
    expect((await refresh(rotated)).statusCode).toBe(401);
  });

  it('logout revokes the refresh token', async () => {
    const { refreshToken } = (await login(ORG_A.ownerEmail, OWNER_PASSWORD)).json();
    const out = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken },
    });
    expect(out.statusCode).toBe(204);
    const again = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken },
    });
    expect(again.statusCode).toBe(401);
  });

  it('requires a token for /me', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/me' });
    expect(res.statusCode).toBe(401);
  });
});

describe('staff PIN on a registered terminal', () => {
  const device = { 'x-device-token': ORG_A.deviceToken };
  const pinLogin = (pin: string, membershipId = ORG_A.ids.staffMembership, headers = device) =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers,
      payload: { membershipId, pin },
    });

  it('lists the location’s staff for the device', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/staff',
      headers: device,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().staff).toEqual([
      {
        membershipId: ORG_A.manager!.membershipId,
        displayName: 'Mia Manager',
        role: 'manager',
        roleName: 'Manager',
        canApprove: true,
        approves: [
          'orders:void',
          'orders:discount',
          'orders:change_others',
          'customers:manage',
          'payments:refund',
          'shifts:manage',
        ],
        onShift: false,
      },
      {
        membershipId: ORG_A.ids.staffMembership,
        displayName: 'Sam Alpha',
        role: 'staff',
        roleName: 'Staff',
        canApprove: false,
        approves: [],
        onShift: false,
      },
    ]);
  });

  it('signs in with the right PIN', async () => {
    const res = await pinLogin(STAFF_PIN);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.displayName).toBe('Sam Alpha');
    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(me.json()).toMatchObject({
      tokenType: 'staff',
      membership: { role: 'staff', locationId: ORG_A.ids.location },
    });
  });

  it('needs a registered device', async () => {
    expect(
      (await pinLogin(STAFF_PIN, ORG_A.ids.staffMembership, {} as typeof device)).statusCode,
    ).toBe(401);
    const bad = await pinLogin(STAFF_PIN, ORG_A.ids.staffMembership, {
      'x-device-token': 'not-a-real-device-token',
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('DEVICE_UNAUTHORIZED');
  });

  it('cannot sign in staff from another organisation, even with their PIN', async () => {
    const res = await pinLogin(STAFF_PIN, ORG_B.ids.staffMembership);
    expect(res.statusCode).toBe(401);
  });

  it('locks the PIN after 5 wrong attempts', async () => {
    for (let i = 0; i < 5; i++) expect((await pinLogin('0000')).statusCode).toBe(401);
    const locked = await pinLogin(STAFF_PIN);
    expect(locked.statusCode).toBe(423);
    expect(locked.json().error.code).toBe('PIN_LOCKED');
  });
});

describe('rate limiting', () => {
  it('throttles repeated sign-in attempts when enabled', async () => {
    const limited = await buildApp(loadConfig({ ...process.env, RATE_LIMIT_ENABLED: 'true' }));
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) {
      const res = await limited.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'nobody@nowhere.test', password: 'x' },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true);
    expect(codes.slice(20)).toEqual([429, 429]);
    await limited.app.close();
  });
});
