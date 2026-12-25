import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CloudClient, loadKeys, loadPairing } from '../src/cloud';
import { accessHeaders, loadRelayConfig } from '../src/config';
import { buildRelay } from '../src/server';
import { fakeCloud, identity } from './fake-cloud';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function config(dir: string, extra: Record<string, string> = {}) {
  return loadRelayConfig({
    RELAY_DB_PATH: path.join(dir, 'relay.sqlite'),
    LOG_LEVEL: 'silent',
    RELAY_TERMINAL_DIST: path.join(dir, 'none'),
    RELAY_KDS_DIST: path.join(dir, 'none'),
    RELAY_CONSOLE_DIST: path.join(dir, 'none'),
    ...extra,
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

describe('a private copy behind Cloudflare Access', () => {
  const token = { RELAY_ACCESS_CLIENT_ID: 'id.access', RELAY_ACCESS_CLIENT_SECRET: 'top-secret' };
  const online = { RELAY_API_URL: 'https://pos.example.test' };

  it('sends the service token with every call, and keeps the pairing when the sign-in page answers', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const cloud = fakeCloud();
    // Access in front of the cloud: with the right token the call goes through, else what `closed` says.
    let secret = 'top-secret';
    let closed = () => new Response(null, { status: 302, headers: { location: 'https://x.test' } });
    const through: string[] = [];
    const front = (async (url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      expect(init?.redirect).toBe('manual');
      if (h.get('cf-access-client-id') !== 'id.access') return closed();
      if (h.get('cf-access-client-secret') !== secret) return closed();
      through.push(new URL(url).pathname);
      return cloud.fetch(url, init);
    }) as typeof fetch;
    const r = await buildRelay(config(dir, { ...online, ...token }), {
      fetch: front,
      startSync: false,
      startPairing: false,
    });
    await r.pairing.tick();
    cloud.claim();
    await r.pairing.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await r.sync.tick()).cloud).toBe('ok');
    // All an Access rule for the Relay has to let through.
    for (const p of through) expect(p).toMatch(/^\/api\/v1\/(relay\/|health$)/);

    // The token was withdrawn: the sign-in page, a bare 403 or an HTML page is never taken for "revoked in HQ".
    secret = 'another';
    for (const answer of [
      closed,
      () => new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } }),
      () => new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } }),
      () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
    ]) {
      closed = answer;
      const status = await r.sync.tick();
      expect(status.cloud).toBe('down');
      expect(status.lastError).toContain('Something in front of the Tably cloud');
      expect(status.lastError).not.toContain('top-secret');
      expect(await loadPairing(r.db)).toEqual({ credential: 'relay-credential', identity });
    }
    secret = 'top-secret';
    expect((await r.sync.tick()).cloud).toBe('ok');
    await r.app.close();
  });

  it('sends nothing without a token, and refuses half of one or plain http', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    expect(accessHeaders(config(dir))).toEqual({});
    expect(accessHeaders(config(dir, { ...online, ...token }))).toEqual({
      'cf-access-client-id': 'id.access',
      'cf-access-client-secret': 'top-secret',
    });
    expect(() => config(dir, { ...online, RELAY_ACCESS_CLIENT_ID: 'id.access' })).toThrow(
      'go together',
    );
    expect(() => config(dir, { ...token, RELAY_API_URL: 'http://pos.example.test' })).toThrow(
      'must be https',
    );
  });
});
