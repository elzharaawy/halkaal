import { schema } from '@tably/db/sqlite';
import { newId } from '@tably/domain';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadRelayConfig } from '../src/config';
import { buildRelay } from '../src/server';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir() {
  const d = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
  dirs.push(d);
  return d;
}

const okFetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
const downFetch = (async () => {
  throw new Error('connect ECONNREFUSED');
}) as typeof fetch;

async function relay(fetchImpl: typeof fetch, extra: Record<string, string> = {}) {
  const dir = tempDir();
  const config = loadRelayConfig({
    RELAY_DB_PATH: path.join(dir, 'relay.sqlite'),
    LOG_LEVEL: 'silent',
    RELAY_TERMINAL_DIST: path.join(dir, 'no-terminal'),
    RELAY_KDS_DIST: path.join(dir, 'no-kds'),
    ...extra,
  });
  return buildRelay(config, { fetch: fetchImpl, startSync: false });
}

describe('relay', () => {
  it('opens SQLite, migrates an empty outbox and reports health', async () => {
    const r = await relay(okFetch);
    await r.sync.tick();
    const res = await r.app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ status: 'ok', service: 'tably-relay', outbox: { pending: 0 } });
    expect(body.checks.sqlite.status).toBe('ok');
    expect(await r.db.select().from(schema.outbox)).toEqual([]);
    await r.app.close();
  });

  it('keeps running and reports degraded when the cloud API is unreachable', async () => {
    const r = await relay(downFetch);
    await r.sync.tick();
    const body = (await r.app.inject({ method: 'GET', url: '/health' })).json();
    expect(body.status).toBe('degraded');
    expect(body.checks.cloud).toMatchObject({ status: 'down', error: 'connect ECONNREFUSED' });
    await r.app.close();
  });

  it('backs off exponentially while offline and resets once the API is back', async () => {
    let up = false;
    const flaky = (async () => {
      if (!up) throw new Error('offline');
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const r = await relay(flaky, { RELAY_SYNC_INTERVAL_MS: '1000' });
    expect(r.sync.nextDelayMs()).toBe(1000);
    await r.sync.tick();
    await r.sync.tick();
    await r.sync.tick();
    expect(r.sync.nextDelayMs()).toBe(8000);
    up = true;
    await r.sync.tick();
    expect(r.sync.nextDelayMs()).toBe(1000);
    await r.app.close();
  });

  it('counts pending outbox items', async () => {
    const r = await relay(okFetch);
    await r.db.insert(schema.outbox).values({
      id: newId(),
      orgId: newId(),
      businessId: newId(),
      locationId: newId(),
      kind: 'order.created',
      payload: { table: 4 },
    });
    const status = await r.sync.tick();
    expect(status.pending).toBe(1);
    const [row] = await r.db.select().from(schema.outbox);
    expect(row).toMatchObject({ status: 'pending', attempts: 0, payload: { table: 4 } });
    expect(row!.createdAt).toBeInstanceOf(Date);
    await r.app.close();
  });

  it('serves a built SPA with fallback to index.html', async () => {
    const dir = tempDir();
    const terminal = path.join(dir, 'terminal');
    mkdirSync(terminal);
    writeFileSync(path.join(terminal, 'index.html'), '<!doctype html><title>Terminal</title>');
    const r = await relay(okFetch, { RELAY_TERMINAL_DIST: terminal });
    const index = await r.app.inject({ method: 'GET', url: '/terminal/' });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain('<title>Terminal</title>');
    const deep = await r.app.inject({ method: 'GET', url: '/terminal/orders/42' });
    expect(deep.statusCode).toBe(200);
    expect(deep.headers['content-type']).toContain('text/html');
    expect((await r.app.inject({ method: 'GET', url: '/kds/' })).statusCode).toBe(404);
    await r.app.close();
  });
});
