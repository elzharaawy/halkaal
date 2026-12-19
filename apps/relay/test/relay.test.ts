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

  it('sends events in seq order and marks only what the cloud confirmed', async () => {
    const r = await relay(okFetch);
    const tenant = { orgId: newId(), businessId: newId(), locationId: newId() };
    const big = 'x'.repeat(300 * 1024);
    for (let seq = 1; seq <= 5; seq++)
      await r.db.insert(schema.outbox).values({
        id: newId(),
        ...tenant,
        kind: 'pin.locked',
        payload: { n: seq, ...(seq <= 3 ? { big } : {}) },
        seq,
        aggregateId: 'a',
        occurredAt: new Date(Date.UTC(2026, 11, 20, 12, seq)),
      });
    const sent: { seqs: number[]; pending: number }[] = [];
    let confirmUpTo = 2;
    r.sync.upload = async (batch) => {
      sent.push({ seqs: batch.events.map((e) => e.seq), pending: batch.queue.pending });
      const last = batch.events.at(-1)?.seq ?? 0;
      return {
        lastSeq: Math.min(last, confirmUpTo),
        applied: batch.events.length,
        skipped: 0,
        quarantined: 0,
        held: 0,
        receivedAt: new Date().toISOString(),
      };
    };
    // 300 KB events: two do not fit a batch (512 KB). The cloud stops at 2, so the tick stops there too.
    let status = await r.sync.tick();
    expect(sent).toEqual([
      { seqs: [1], pending: 4 },
      { seqs: [2], pending: 3 },
      { seqs: [3, 4, 5], pending: 0 },
    ]);
    const statuses = async () =>
      (await r.db.select().from(schema.outbox)).map((o) => [o.seq, o.status]).sort();
    expect(await statuses()).toEqual([
      [1, 'sent'],
      [2, 'sent'],
      [3, 'pending'],
      [4, 'pending'],
      [5, 'pending'],
    ]);
    expect(status).toMatchObject({ pending: 3, lastSyncedSeq: 2 });
    expect(status.oldestPendingAt).toBe(new Date(Date.UTC(2026, 11, 20, 12, 3)).toISOString());

    // Next tick: the unconfirmed ones again; then an empty batch is only a heartbeat.
    sent.length = 0;
    confirmUpTo = 99;
    status = await r.sync.tick();
    expect(sent).toEqual([{ seqs: [3, 4, 5], pending: 0 }]);
    expect(status).toMatchObject({ pending: 0, pendingBytes: 0, lastSyncedSeq: 5 });
    sent.length = 0;
    await r.sync.tick();
    expect(sent).toEqual([{ seqs: [], pending: 0 }]);
    await r.app.close();
  });

  it('keeps everything pending when a batch fails', async () => {
    const r = await relay(okFetch);
    await r.db.insert(schema.outbox).values({
      id: newId(),
      orgId: newId(),
      businessId: newId(),
      locationId: newId(),
      kind: 'pin.locked',
      payload: {},
      seq: 1,
      aggregateId: 'a',
      occurredAt: new Date(),
    });
    r.sync.upload = async () => {
      throw new Error('socket hang up');
    };
    const status = await r.sync.tick();
    expect(status).toMatchObject({ cloud: 'down', pending: 1, lastError: 'socket hang up' });
    expect(status.offlineSince).not.toBeNull();
    const [row] = await r.db.select().from(schema.outbox);
    expect(row!.status).toBe('pending');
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
