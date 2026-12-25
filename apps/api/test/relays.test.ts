import { relaySignedText } from '@tably/domain';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { verify as verifyArgon } from '@node-rs/argon2';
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

const loc = ORG_A.ids.location;
const network = { lanAddresses: ['192.168.1.20'], latencyMs: 38 };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** A new Relay box: its key pair and a pairing request. */
async function newRelay() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/relay/pairing-requests',
    payload: {
      publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      version: '0.0.0',
      network,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  const created = res.json();
  expect(created.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  return { privateKey, ...created } as {
    privateKey: KeyObject;
    requestId: string;
    code: string;
    pollSecret: string;
  };
}

const poll = (relay: { requestId: string; pollSecret: string }) =>
  ctx.app.inject({
    method: 'POST',
    url: `/api/v1/relay/pairing-requests/${relay.requestId}/poll`,
    payload: { pollSecret: relay.pollSecret },
  });

const claim = (code: string, extra: object = {}, token = owner, locationId = loc) =>
  ctx.app.inject({
    method: 'POST',
    url: `/api/v1/locations/${locationId}/relays`,
    headers: bearer(token),
    payload: { code, name: 'Back office PC', ...extra },
  });

/** A signed request from a paired Relay. */
function signed(
  credential: string,
  key: KeyObject,
  url: string,
  opts: { at?: number; keyFor?: string } = {},
) {
  const timestamp = String(opts.at ?? Date.now());
  const signature = sign(
    null,
    Buffer.from(relaySignedText('GET', opts.keyFor ?? url, timestamp, sha(''))),
    key,
  ).toString('base64');
  return ctx.app.inject({
    method: 'GET',
    url,
    headers: {
      'x-device-token': credential,
      'x-relay-timestamp': timestamp,
      'x-relay-signature': signature,
    },
  });
}

async function paired() {
  const relay = await newRelay();
  expect((await claim(relay.code)).statusCode).toBe(201);
  const result = (await poll(relay)).json();
  return { ...relay, credential: result.credential as string };
}

describe('relay pairing', () => {
  it('shows a code, is claimed in HQ, and collects its credential once', async () => {
    const relay = await newRelay();
    expect((await poll(relay)).json()).toMatchObject({ status: 'pending' });

    // The code is typed in HQ, in any case and with a dash.
    const typed = `${relay.code.slice(0, 3).toLowerCase()}-${relay.code.slice(3)}`;
    const res = await claim(typed);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      device: { name: 'Back office PC', locationId: loc },
      version: '0.0.0',
      network,
    });
    // The same code cannot be claimed twice.
    expect((await claim(relay.code)).json().error.code).toBe('INVALID_PAIRING_CODE');

    const result = (await poll(relay)).json();
    expect(result).toMatchObject({
      status: 'paired',
      relay: { name: 'Back office PC', orgId: ORG_A.ids.org, locationId: loc },
    });
    expect(result.credential).toEqual(expect.any(String));
    expect((await poll(relay)).statusCode).toBe(404);

    const devices = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/devices', headers: bearer(owner) })
    ).json();
    expect(devices.devices).toContainEqual(
      expect.objectContaining({ kind: 'relay', name: 'Back office PC' }),
    );
  });

  it('refuses wrong codes, wrong poll secrets, bad keys and other organisations', async () => {
    const relay = await newRelay();
    expect((await claim('AAAAAA')).json().error.code).toBe('INVALID_PAIRING_CODE');
    expect((await claim('ABC10O')).statusCode).toBe(400); // 0, 1 and O are never in a code
    expect((await poll({ ...relay, pollSecret: 'x'.repeat(43) })).statusCode).toBe(404);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await claim(relay.code, {}, other)).statusCode).toBe(404); // ORG_A's location is invisible
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relay/pairing-requests',
      payload: {
        publicKey: Buffer.from('not a key at all, just text here').toString('base64'),
        version: '0',
        network,
      },
    });
    expect(bad.json().error.code).toBe('INVALID_PUBLIC_KEY');
  });

  it('keeps one Relay per location: a new one must replace the old', async () => {
    const first = await paired();
    const second = await newRelay();
    expect((await claim(second.code)).json().error.code).toBe('RELAY_EXISTS');
    expect((await claim(second.code, { replace: true })).statusCode).toBe(201);
    expect((await signed(first.credential, first.privateKey, '/api/v1/relay/me')).statusCode).toBe(
      401,
    );
  });
});

describe('signed relay requests', () => {
  it('accepts the credential with a valid signature, and nothing less', async () => {
    const relay = await paired();
    const me = await signed(relay.credential, relay.privateKey, '/api/v1/relay/me');
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json()).toMatchObject({ locationId: loc, businessId: ORG_A.ids.business });

    // Another key, a signature for another path, a stale clock, or no signature: refused.
    const stranger = generateKeyPairSync('ed25519').privateKey;
    expect((await signed(relay.credential, stranger, '/api/v1/relay/me')).statusCode).toBe(401);
    expect(
      (
        await signed(relay.credential, relay.privateKey, '/api/v1/relay/me', {
          keyFor: '/api/v1/devices',
        })
      ).statusCode,
    ).toBe(401);
    const stale = await signed(relay.credential, relay.privateKey, '/api/v1/relay/me', {
      at: Date.now() - 10 * 60_000,
    });
    expect(stale.json().error.code).toBe('RELAY_CLOCK_SKEW');
    const bare = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relay/me',
      headers: { 'x-device-token': relay.credential },
    });
    expect(bare.statusCode).toBe(401);
  });

  it('does not let a Relay credential act as a tablet', async () => {
    const relay = await paired();
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/staff',
      headers: { 'x-device-token': relay.credential },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('DEVICE_UNAUTHORIZED');
  });
});

describe('HQ data for the Relay (snapshot)', () => {
  const hq = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(owner), payload });

  it('holds the menu, tables, staff with PIN hashes and tablets, versioned by content', async () => {
    const biz = ORG_A.ids.business;
    const tax = (
      await hq('POST', `/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 })
    ).json();
    const cat = (await hq('POST', `/businesses/${biz}/menu-categories`, { name: 'Mains' })).json();
    const burger = (
      await hq('POST', `/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name: 'Burger',
        basePriceMinor: 1200,
      })
    ).json();
    await hq('POST', `/locations/${loc}/tables`, { name: '12', seats: 4 });

    const relay = await paired();
    const first = await signed(relay.credential, relay.privateKey, '/api/v1/relay/snapshot');
    expect(first.statusCode, first.body).toBe(200);
    const { changed, version, snapshot } = first.json();
    expect(changed).toBe(true);
    expect(snapshot.location).toMatchObject({ id: loc, name: ORG_A.locationName });
    expect(snapshot.business).toMatchObject({ id: biz, name: ORG_A.businessName, currency: 'USD' });
    expect(snapshot.menu.categories[0].items[0]).toMatchObject({ id: burger.id, priceMinor: 1200 });
    expect(snapshot.revenueAccounts).toHaveProperty(burger.id);
    expect(snapshot.tables).toEqual([expect.objectContaining({ name: '12', seats: 4 })]);
    // Staff and the manager have PINs; the PIN hash checks offline.
    const sam = snapshot.staff.find(
      (m: { displayName: string }) => m.displayName === ORG_A.staffName,
    );
    expect(await verifyArgon(sam.pinHash, STAFF_PIN)).toBe(true);
    expect(snapshot.staff.map((m: { membershipId: string }) => m.membershipId)).toContain(
      ORG_A.manager!.membershipId,
    );
    // Tablets only (token hashes), never the Relay itself.
    expect(snapshot.devices).toEqual([
      {
        id: ORG_A.ids.device,
        name: ORG_A.deviceName,
        kind: 'terminal',
        tokenHash: sha(ORG_A.deviceToken),
      },
    ]);

    // Asking with the version it holds: nothing to download.
    const same = await signed(
      relay.credential,
      relay.privateKey,
      `/api/v1/relay/snapshot?since=${version}`,
    );
    expect(same.json()).toEqual({
      changed: false,
      version,
      orderCounters: [],
      // Beside the HQ copy, with a version of its own.
      customers: { version: expect.any(String), lastSeq: 0, data: { holdDays: 30, customers: [] } },
    });

    // A price change in HQ and a revoked tablet show up as a new version.
    await hq('PATCH', `/menu-items/${burger.id}`, { basePriceMinor: 1350 });
    await hq('DELETE', `/devices/${ORG_A.ids.device}`);
    const next = (
      await signed(relay.credential, relay.privateKey, `/api/v1/relay/snapshot?since=${version}`)
    ).json();
    expect(next.changed).toBe(true);
    expect(next.version).not.toBe(version);
    expect(next.snapshot.menu.categories[0].items[0].priceMinor).toBe(1350);
    expect(next.snapshot.devices).toEqual([]);
    expect(next.snapshot.unavailableItemIds).toEqual([]);

    // 86'd in HQ: the item stays in the copy (the kitchen can bring it back) and is listed as unavailable.
    await hq('PUT', `/menu-items/${burger.id}/overrides/${loc}`, {
      priceMinor: null,
      isAvailable: false,
    });
    const sold = (
      await signed(
        relay.credential,
        relay.privateKey,
        `/api/v1/relay/snapshot?since=${next.version}`,
      )
    ).json();
    expect(sold.snapshot.menu.categories[0].items[0].id).toBe(burger.id);
    expect(sold.snapshot.unavailableItemIds).toEqual([burger.id]);
  });

  it('is only for a signed, paired Relay', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relay/snapshot',
      headers: { 'x-device-token': ORG_A.deviceToken },
    });
    expect(res.statusCode).toBe(401);
  });
});
