import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LogBook, readLine, redact } from '../src/log-book';

const AT = '2026-12-24T10:00:00.000Z';
const line = (fields: object) => JSON.stringify({ level: 30, time: Date.parse(AT), ...fields });

describe('the log on the console', () => {
  it.each([
    ['a PIN', 'wrong PIN: 4321 for Ana', '4321'],
    ['a PIN in JSON', '{"pin":"4321"}', '4321'],
    ['a password', 'password=hunter2 refused', 'hunter2'],
    ['a pairing code', 'Enter the code K7MQ2P in HQ', 'K7MQ2P'],
    ['a code in an address', 'GET /terminal/?pair=123456 failed', '123456'],
    ['a bearer token', 'authorization: Bearer abc.def', 'abc.def'],
    ['a JWT', 'got eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl here', 'eyJhbGciOi'],
    ['a PIN hash', 'hash $argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA', 'argon2id'],
    ['a hex key', 'key 0123456789abcdef0123456789abcdef', '0123456789abcdef'],
    ['a login in an address', 'proxy http://user:letmein@10.0.0.2:8080', 'letmein'],
    ['an e-mail address', 'guest jo@example.com wrote', 'jo@example.com'],
    ['a failed query', 'Failed query: insert into x values (?) params: Jo,4321', '4321'],
    ['a private key', '-----BEGIN PRIVATE KEY-----\nMC4CAQ\n-----END PRIVATE KEY-----', 'MC4CAQ'],
  ])('hides %s', (_what, text, secret) => {
    expect(redact(text)).not.toContain(secret);
    // Wherever it turns up: as the message, as the error, in a field that is shown.
    for (const row of [
      { msg: text },
      { msg: 'x', err: { message: text } },
      { msg: 'x', name: text },
    ])
      expect(JSON.stringify(readLine(line(row), AT))).not.toContain(secret);
  });

  it('keeps what helps: ids, addresses and versions', () => {
    const text = 'order 01900000-0000-7000-8000-000000000001 at http://192.168.1.10:9100, 0.1.4';
    expect(redact(text)).toBe(text);
  });

  it('shows only known fields, never headers or bodies', () => {
    const entry = readLine(
      line({
        level: 50,
        msg: 'request failed',
        version: '0.1.4',
        body: { note: 'body text' },
        guest: 'Jo Smith',
        req: { method: 'POST', url: '/api/v1/orders?x=1', headers: { cookie: 'c' } },
        res: { statusCode: 500 },
        err: { message: 'disk is full', stack: 'at secret.ts' },
      }),
      '',
    );
    expect(entry).toEqual({
      at: AT,
      level: 'error',
      message: 'request failed',
      detail: 'disk is full · POST /api/v1/orders · version 0.1.4',
    });
  });

  it('leaves out ordinary requests and lines it does not know', () => {
    expect(readLine(line({ msg: 'incoming request', req: {} }), AT)).toBeNull();
    expect(readLine(line({ msg: 'request completed', res: { statusCode: 200 } }), AT)).toBeNull();
    expect(readLine('something printed by a library', AT)).toBeNull();
    expect(readLine('{broken', AT)).toBeNull();
    expect(readLine('service: started node', AT)).toMatchObject({
      message: 'service: started node',
    });
  });

  it('starts from the end of the service log, newest first', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-log-'));
    try {
      const file = path.join(dir, 'relay.log');
      const rows = Array.from({ length: 9_000 }, (_, i) =>
        line({ msg: `entry ${i}`, filler: 'x'.repeat(60) }),
      );
      writeFileSync(file, rows.join('\r\n') + '\r\n');
      const book = new LogBook(file);
      book.add(line({ level: 40, msg: 'after the restart' }));
      const latest = book.latest(3);
      expect(latest.map((e) => e.message)).toEqual([
        'after the restart',
        'entry 8999',
        'entry 8998',
      ]);
      expect(latest[0]!.level).toBe('warning');
      expect(book.latest(5_000)).toHaveLength(1_000);
      expect(new LogBook(path.join(dir, 'missing.log')).latest(5)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
