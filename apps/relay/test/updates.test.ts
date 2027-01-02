import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { packBundle, unpackBundle } from '../src/bundle';
import { readUpdateState, UpdateService, writeUpdateState } from '../src/updates';
import type { Store } from '../src/store';

const dir = mkdtempSync(path.join(tmpdir(), 'tably-updates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const d = path.join(dir, String(++n));
  mkdirSync(d);
  return d;
};

describe('release bundles', () => {
  it('pack and unpack the files of a release folder, without source maps', () => {
    const src = fresh();
    mkdirSync(path.join(src, 'relay', 'migrations'), { recursive: true });
    mkdirSync(path.join(src, 'apps', 'terminal', 'assets'), { recursive: true });
    writeFileSync(path.join(src, 'relay', 'main.js'), 'main');
    writeFileSync(path.join(src, 'relay', 'main.js.map'), 'map');
    writeFileSync(path.join(src, 'relay', 'migrations', '0000.sql'), 'select 1;');
    writeFileSync(
      path.join(src, 'apps', 'terminal', 'assets', 'logo.png'),
      Buffer.from([0, 255, 1]),
    );
    writeFileSync(path.join(src, 'apps', 'terminal', 'empty.txt'), '');

    const out = fresh();
    expect(unpackBundle(packBundle(src), out).sort()).toEqual([
      'apps/terminal/assets/logo.png',
      'apps/terminal/empty.txt',
      'relay/main.js',
      'relay/migrations/0000.sql',
    ]);
    expect(readFileSync(path.join(out, 'apps/terminal/assets/logo.png'))).toEqual(
      Buffer.from([0, 255, 1]),
    );
    expect(existsSync(path.join(out, 'relay/main.js.map'))).toBe(false);
  });

  /** A bundle with these entries, as a hostile one could be made. */
  const forged = (entries: { path: string; size: number }[], body = Buffer.alloc(0)) => {
    const header = Buffer.from(JSON.stringify(entries));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    return gzipSync(Buffer.concat([Buffer.from('TABLY-RELAY-BUNDLE 1\n'), length, header, body]));
  };

  it('refuses entries that would land outside the folder, and malformed bundles', () => {
    for (const p of [
      '../evil.js',
      'relay/../../evil.js',
      '/etc/evil',
      'C:/evil',
      'a\\..\\evil',
      'a//b',
    ])
      expect(
        () => unpackBundle(forged([{ path: p, size: 1 }], Buffer.from('x')), fresh()),
        p,
      ).toThrow();
    expect(() => unpackBundle(forged([{ path: 'a', size: 5 }], Buffer.from('x')), fresh())).toThrow(
      /Truncated/,
    );
    expect(() => unpackBundle(forged([], Buffer.from('extra')), fresh())).toThrow(/Trailing/);
    expect(() => unpackBundle(gzipSync(Buffer.from('not a bundle')), fresh())).toThrow(
      /Not a Relay/,
    );
    expect(existsSync(path.join(dir, 'evil.js'))).toBe(false);
  });
});

describe('confirming an update', () => {
  const service = (updates: string, running: string) =>
    new UpdateService({
      dir: updates,
      current: running || '0.1.0',
      publicKey: null,
      store: {} as Store,
      sqlite: {} as never,
      dbPath: '',
      log: { info: () => {}, warn: () => {}, error: () => {} } as never,
      running,
    });

  it('marks a healthy trial ok and removes older versions, keeping the one to go back to', async () => {
    const updates = fresh();
    for (const v of ['0.8.0', '0.9.0', '1.0.0'])
      mkdirSync(path.join(updates, 'versions', v, 'relay'), { recursive: true });
    writeUpdateState(updates, {
      version: '1.0.0',
      previous: '0.9.0',
      state: 'trial',
      failed: ['0.9.5'],
      db: 'relay.sqlite',
      backup: 'backup.sqlite',
    });
    expect(await service(updates, '1.0.0').confirm(async () => true)).toBe('confirmed');
    expect(readUpdateState(updates)).toMatchObject({
      version: '1.0.0',
      state: 'ok',
      failed: ['0.9.5'],
    });
    expect(existsSync(path.join(updates, 'versions', '0.8.0'))).toBe(false);
    expect(existsSync(path.join(updates, 'versions', '0.9.0'))).toBe(true);
  });

  it('leaves an unhealthy trial for the wrapper to roll back, and ignores a normal start', async () => {
    const updates = fresh();
    writeUpdateState(updates, {
      version: '1.0.0',
      previous: '',
      state: 'trial',
      failed: [],
      db: '',
      backup: '',
    });
    expect(await service(updates, '1.0.0').confirm(async () => false)).toBe('unhealthy');
    expect(readUpdateState(updates).state).toBe('trial');
    // The installed version running (the trial is someone else's): nothing to confirm.
    expect(await service(updates, '').confirm(async () => true)).toBe('not-trial');
    expect(readUpdateState(updates).state).toBe('trial');
  });
});
