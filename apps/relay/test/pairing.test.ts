import { relaySignedText, type RelaySnapshot } from '@tably/domain';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CloudClient, loadKeys, loadPairing } from '../src/cloud';
import { loadRelayConfig } from '../src/config';
import { buildRelay } from '../src/server';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const identity = {
  deviceId: '01900000-0000-7000-8000-000000000010',
  name: 'Back office PC',
  orgId: '01900000-0000-7000-8000-000000000001',
  businessId: '01900000-0000-7000-8000-000000000002',
  businessName: "Nonna's Kitchen",
  locationId: '01900000-0000-7000-8000-000000000003',
  locationName: 'Camden High St',
};

const L = identity.locationId;
const snapshot: RelaySnapshot = {
  location: {
    id: L,
    name: identity.locationName,
    timezone: 'America/New_York',
    dayRolloverHour: 4,
    address: ['1 Camden High St'],
  },
  business: {
    id: identity.businessId,
    name: identity.businessName,
    legalName: null,
    taxId: null,
    currency: 'USD',
  },
  menu: {
    locationId: L,
    businessId: identity.businessId,
    currency: 'USD',
    courseNames: ['Starters', 'Mains', 'Desserts'],
    taxCategories: [],
    stations: [],
    categories: [],
  },
  revenueAccounts: {},
  tables: [
    {
      id: '01900000-0000-7000-8000-000000000020',
      name: 'T1',
      area: 'Main',
      seats: 2,
      posX: 10,
      posY: 10,
      isActive: true,
    },
  ],
  staff: [
    {
      membershipId: '01900000-0000-7000-8000-000000000030',
      userId: '01900000-0000-7000-8000-000000000031',
      displayName: 'Marco Rossi',
      roleKey: 'server',
      permissions: ['pos:use'],
      pinHash: '$argon2id$fake',
    },
  ],
  devices: [],
};

/** A stand-in for the cloud API's pairing endpoints; `claim()` is the admin entering the code. */
function fakeCloud() {
  const state = {
    claimed: false,
    revoked: false,
    publicKey: '',
    codes: 0,
    signedOk: 0,
    snapshotVersion: 'v1',
    snapshotsSent: 0,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.pathname === '/api/v1/health') return json({ status: 'ok' });
    if (url.pathname === '/api/v1/relay/pairing-requests') {
      state.publicKey = body.publicKey;
      state.codes += 1;
      return json(
        {
          requestId: '01900000-0000-7000-8000-000000000099',
          code: 'K74Q2M',
          pollSecret: 'secret-'.repeat(4),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
        201,
      );
    }
    if (url.pathname.endsWith('/poll'))
      return json(
        state.claimed
          ? { status: 'paired', credential: 'relay-credential', relay: identity }
          : { status: 'pending', expiresAt: new Date(Date.now() + 600_000).toISOString() },
      );
    if (url.pathname === '/api/v1/relay/me' || url.pathname === '/api/v1/relay/snapshot') {
      // Check the signature exactly as the API does.
      const headers = new Headers(init?.headers);
      const text = relaySignedText(
        init?.method ?? 'GET',
        url.pathname + url.search, // the API signs req.url, query included
        headers.get('x-relay-timestamp')!,
        createHash('sha256').update('').digest('hex'),
      );
      const key = createPublicKey({
        key: Buffer.from(state.publicKey, 'base64'),
        format: 'der',
        type: 'spki',
      });
      const ok =
        !state.revoked &&
        headers.get('x-device-token') === 'relay-credential' &&
        verify(
          null,
          Buffer.from(text),
          key,
          Buffer.from(headers.get('x-relay-signature')!, 'base64'),
        );
      if (!ok) return json({ error: { code: 'RELAY_UNAUTHORIZED', message: 'no' } }, 401);
      state.signedOk += 1;
      if (url.pathname.endsWith('/me')) return json(identity);
      if (url.searchParams.get('since') === state.snapshotVersion)
        return json({ changed: false, version: state.snapshotVersion });
      state.snapshotsSent += 1;
      return json({ changed: true, version: state.snapshotVersion, snapshot });
    }
    return json({ error: { code: 'NOT_FOUND', message: url.pathname } }, 404);
  }) as typeof fetch;
  return { state, fetch: fetchImpl, claim: () => (state.claimed = true) };
}

function config(dir: string) {
  return loadRelayConfig({
    RELAY_DB_PATH: path.join(dir, 'relay.sqlite'),
    LOG_LEVEL: 'silent',
    RELAY_TERMINAL_DIST: path.join(dir, 'none'),
    RELAY_KDS_DIST: path.join(dir, 'none'),
    RELAY_CONSOLE_DIST: path.join(dir, 'none'),
  });
}

describe('relay pairing', () => {
  it('shows a code, pairs when the admin enters it, and stays paired after a restart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const cloud = fakeCloud();
    const r = await buildRelay(config(dir), {
      fetch: cloud.fetch,
      startSync: false,
      startPairing: false,
    });

    expect(await r.pairing.tick()).toEqual({
      status: 'unpaired',
      code: 'K74Q2M',
      expiresAt: expect.any(String),
    });
    const status = (await r.app.inject({ method: 'GET', url: '/relay/status' })).json();
    expect(status.pairing).toMatchObject({ status: 'unpaired', code: 'K74Q2M' });
    expect(cloud.state.publicKey).toBe(r.keys.publicKey);

    await r.pairing.tick(); // still pending
    expect(r.pairing.state.status).toBe('unpaired');
    cloud.claim();
    expect(await r.pairing.tick()).toEqual({ status: 'paired', identity });
    expect(await loadPairing(r.db)).toEqual({ credential: 'relay-credential', identity });
    const keys = r.keys.publicKey;
    await r.app.close();

    // After a restart: same key, still paired, no new code asked for.
    const again = await buildRelay(config(dir), {
      fetch: cloud.fetch,
      startSync: false,
      startPairing: false,
    });
    expect(again.keys.publicKey).toBe(keys);
    expect(
      (await again.app.inject({ method: 'GET', url: '/relay/status' })).json().pairing,
    ).toEqual({
      status: 'paired',
      identity,
    });
    expect(cloud.state.codes).toBe(1);
    await again.app.close();
  });

  it('signs requests to the cloud with its key', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const cloud = fakeCloud();
    const r = await buildRelay(config(dir), {
      fetch: cloud.fetch,
      startSync: false,
      startPairing: false,
    });
    await r.pairing.tick();
    cloud.claim();
    await r.pairing.tick();
    const client = new CloudClient('http://cloud.test', cloud.fetch);
    const keys = await loadKeys(r.db);
    expect(
      await client.request('GET', '/relay/me', {
        signedBy: { keys, credential: 'relay-credential' },
      }),
    ).toEqual(identity);
    expect(cloud.state.signedOk).toBe(1);
    await expect(
      client.request('GET', '/relay/me', { signedBy: { keys, credential: 'stolen' } }),
    ).rejects.toMatchObject({ status: 401, code: 'RELAY_UNAUTHORIZED' });
    await r.app.close();
  });

  it('checks the cloud with signed requests once paired, and pairs again when revoked', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const cloud = fakeCloud();
    const r = await buildRelay(config(dir), {
      fetch: cloud.fetch,
      startSync: false,
      startPairing: false,
    });
    await r.pairing.tick();
    cloud.claim();
    await r.pairing.tick();
    await new Promise((resolve) => setTimeout(resolve, 10)); // onPaired loads the credential
    expect((await r.sync.tick()).cloud).toBe('ok');
    expect(cloud.state.signedOk).toBe(1);

    // Revoked in HQ: the signed check fails, the credential is forgotten and a new code is shown.
    cloud.state.revoked = true;
    cloud.state.claimed = false;
    const status = await r.sync.tick();
    expect(status.lastError).toBe('This Relay was revoked in HQ: pair it again');
    expect(await loadPairing(r.db)).toBeNull();
    await expect.poll(() => r.pairing.state.status).toBe('unpaired');
    await r.app.close();
  });

  it('downloads the HQ data, asks only for changes, and keeps it across a restart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const cloud = fakeCloud();
    const opts = { fetch: cloud.fetch, startSync: false, startPairing: false };
    const r = await buildRelay(config(dir), opts);
    expect((await r.app.inject({ method: 'GET', url: '/relay/status' })).json().hqData).toBeNull();
    await r.pairing.tick();
    cloud.claim();
    await r.pairing.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));

    await r.sync.tick();
    expect(cloud.state.snapshotsSent).toBe(1);
    expect(r.hq.snapshot?.staff[0]?.displayName).toBe('Marco Rossi');
    const hqData = (await r.app.inject({ method: 'GET', url: '/relay/status' })).json().hqData;
    expect(hqData).toMatchObject({ version: 'v1', items: 0, staff: 1, tables: 1 });

    // Unchanged: the cloud answers "no change" and nothing is rewritten.
    await r.sync.tick();
    expect(cloud.state.signedOk).toBe(2);
    expect(cloud.state.snapshotsSent).toBe(1);
    expect(r.hq.summary()?.receivedAt).toBe(hqData.receivedAt);

    // Changed in HQ: the new version replaces it.
    cloud.state.snapshotVersion = 'v2';
    await r.sync.tick();
    expect(r.hq.version).toBe('v2');
    await r.app.close();

    // Restart offline: the Relay still has what it last downloaded.
    const down = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch;
    const again = await buildRelay(config(dir), { ...opts, fetch: down });
    expect(again.hq.version).toBe('v2');
    expect(again.hq.snapshot?.tables).toHaveLength(1);
    await again.app.close();
  });

  it('waits, without a code, while the cloud cannot be reached', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const down = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch;
    const r = await buildRelay(config(dir), { fetch: down, startSync: false, startPairing: false });
    expect(await r.pairing.tick()).toEqual({ status: 'waiting', error: 'connect ECONNREFUSED' });
    await r.app.close();
  });
});
