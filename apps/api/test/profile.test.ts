import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, ORG_A, OWNER_PASSWORD, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});
beforeEach(resetDatabase);

const NEW = 'a-brand-new-password';
const post = (url: string, payload: object, token?: string) =>
  ctx.app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: token ? bearer(token) : {},
    payload,
  });
const login = (password = OWNER_PASSWORD) =>
  post('/auth/login', { email: ORG_A.ownerEmail, password });
const session = async () =>
  (await login()).json() as { accessToken: string; refreshToken: string; orgId: string };
const me = async (token: string) =>
  (await ctx.app.inject({ url: '/api/v1/me', headers: bearer(token) })).statusCode;
const change = (token: string, currentPassword = OWNER_PASSWORD, newPassword = NEW) =>
  post('/me/password', { currentPassword, newPassword }, token);
const refresh = (refreshToken: string) => post('/auth/refresh', { refreshToken });
const pinLogin = async () =>
  (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    })
  ).json().accessToken as string;

describe('your own profile', () => {
  it('changes your name, and only yours', async () => {
    const { accessToken } = await session();
    const rename = (displayName: string, token = accessToken) =>
      ctx.app.inject({
        method: 'PATCH',
        url: '/api/v1/me',
        headers: bearer(token),
        payload: { displayName },
      });
    expect((await rename('  Olivia Park ')).json()).toEqual({ displayName: 'Olivia Park' });
    const res = await ctx.app.inject({ url: '/api/v1/me', headers: bearer(accessToken) });
    expect(res.json().user.displayName).toBe('Olivia Park');
    expect((await rename('   ')).statusCode).toBe(400);
    // A tablet's PIN session is not an HQ sign-in.
    expect((await rename('Someone', await pinLogin())).statusCode).toBe(403);
    const names = await owners.db.select({ n: schema.users.displayName }).from(schema.users);
    expect(names.filter((r) => r.n === 'Olivia Park')).toHaveLength(1);
  });

  it('asks for the current password, and changes nothing when it is wrong', async () => {
    const here = await session();
    const wrong = await change(here.accessToken, 'not-my-password');
    // 403, not 401: the session itself is fine, so HQ must not sign the person out.
    expect([wrong.statusCode, wrong.json().error.code]).toEqual([403, 'WRONG_PASSWORD']);
    expect((await change(here.accessToken, OWNER_PASSWORD, 'short')).statusCode).toBe(400);
    const same = await change(here.accessToken, OWNER_PASSWORD, OWNER_PASSWORD);
    expect(same.json().error.code).toBe('SAME_PASSWORD');
    expect(await me(here.accessToken)).toBe(200);
    expect((await login()).statusCode).toBe(200);
  });

  it('signs out every other session at once and keeps this one', async () => {
    const [here, there] = [await session(), await session()];
    const till = await pinLogin();
    const res = await change(here.accessToken);
    expect(res.statusCode, res.body).toBe(200);
    const fresh = res.json() as typeof here;
    expect(fresh.orgId).toBe(here.orgId);

    // The other browser: its access token stops now, not in 15 minutes, and it cannot renew it.
    expect(await me(there.accessToken)).toBe(401);
    expect((await refresh(there.refreshToken)).statusCode).toBe(401);
    expect((await refresh(here.refreshToken)).statusCode).toBe(401);
    // That attempt is not taken for theft: this browser goes on, and renews.
    expect(await me(fresh.accessToken)).toBe(200);
    const next = await refresh(fresh.refreshToken);
    expect(next.statusCode, next.body).toBe(200);
    expect(await me(next.json().accessToken)).toBe(200);

    expect((await login()).statusCode).toBe(401);
    expect((await login(NEW)).statusCode).toBe(200);
    // The tills use PINs and are left alone.
    const floor = await ctx.app.inject({
      url: `/api/v1/locations/${ORG_A.ids.location}/floor`,
      headers: bearer(till),
    });
    expect(floor.statusCode).toBe(200);
  });

  it('a sign-in with the old password racing the change never survives it', async () => {
    const here = await session();
    const [changed, ...others] = await Promise.all([
      change(here.accessToken),
      ...Array.from({ length: 6 }, () => login()),
    ]);
    expect(changed!.statusCode).toBe(200);
    for (const o of others)
      if (o.statusCode === 200) {
        expect(await me(o.json().accessToken)).toBe(401);
        expect((await refresh(o.json().refreshToken)).statusCode).toBe(401);
      }
    expect(await me(changed!.json().accessToken)).toBe(200);
  });

  it('two changes at once: one wins', async () => {
    const here = await session();
    const both = await Promise.all([
      change(here.accessToken, OWNER_PASSWORD, 'first-new-password'),
      change(here.accessToken, OWNER_PASSWORD, 'second-new-password'),
    ]);
    expect(both.filter((r) => r.statusCode === 200)).toHaveLength(1);
  });

  it('works while HQ is read-only for an unpaid subscription', async () => {
    await owners.db
      .update(schema.subscriptions)
      .set({ status: 'cancelled' })
      .where(eq(schema.subscriptions.orgId, ORG_A.ids.org));
    const here = await session();
    expect((await change(here.accessToken)).statusCode).toBe(200);
  });
});
