import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { findCsc } from '../scripts/installer.mjs';

/*
 * The service wrapper's update handling (service/TablyRelayService.cs), compiled with the C# compiler that ships with
 * Windows and run in --console mode with stand-in Relays: small scripts that log that they ran and then act as an
 * update would (install, confirm, crash, or stay silent).
 */
describe.skipIf(process.platform !== 'win32')('service wrapper: updates and rollback', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tably-service-'));
  const exe = path.join(dir, 'TablyRelayService.exe');
  const running: ChildProcess[] = [];

  beforeAll(() => {
    const r = spawnSync(
      findCsc(),
      [
        '-nologo',
        '-warnaserror+',
        `-out:${exe}`,
        '-reference:System.ServiceProcess.dll',
        path.join(__dirname, '..', 'service', 'TablyRelayService.cs'),
      ],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stdout).toBe(0);
  });
  afterEach(async () => {
    for (const w of running.splice(0)) await stop(w);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // A stand-in Relay: logs that it ran (runs.log in the data folder), then does what `act` says.
  const relay = (name: string, act: string) => `
const fs = require('fs');
fs.appendFileSync('runs.log', ${JSON.stringify(name)} + '\\n');
const stay = () => { process.stdin.on('end', () => process.exit(0)); process.stdin.resume(); };
${act}
`;

  let n = 0;
  /** A data folder with the installed Relay and version 2.0.0 downloaded. */
  function venue(installed: string, update: string) {
    const root = path.join(dir, `venue-${++n}`);
    const data = path.join(root, 'data');
    mkdirSync(path.join(data, 'updates', 'versions', '2.0.0', 'relay'), { recursive: true });
    mkdirSync(path.join(root, 'app', 'relay'), { recursive: true });
    const main = path.join(root, 'app', 'relay', 'main.js');
    writeFileSync(main, relay('installed', installed));
    writeFileSync(
      path.join(data, 'updates', 'versions', '2.0.0', 'relay', 'main.js'),
      relay('2.0.0', update),
    );
    const db = path.join(data, 'relay.sqlite');
    const backup = path.join(data, 'updates', 'backup.sqlite');
    const trialState = [
      'version=2.0.0',
      'previous=',
      'state=trial',
      'failed=',
      `db=${db}`,
      `backup=${backup}`,
    ].join('\n');
    return {
      data,
      main,
      db,
      backup,
      trialState,
      runs: () => readFileSync(path.join(data, 'runs.log'), 'utf8').trim().split('\n'),
      state: () =>
        Object.fromEntries(
          readFileSync(path.join(data, 'updates', 'state'), 'utf8')
            .split(/\r?\n/)
            .filter((l) => l.includes('='))
            .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
        ),
    };
  }

  function start(v: ReturnType<typeof venue>, env: Record<string, string> = {}) {
    const w = spawn(exe, ['--console', process.execPath, v.main, v.data], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    running.push(w);
    return w;
  }

  async function stop(w: ChildProcess) {
    if (w.exitCode !== null) return;
    const exited = new Promise((resolve) => w.once('exit', resolve));
    w.stdin?.end();
    await exited;
  }

  it('starts the update after the Relay installs it (exit 75) and keeps it once it reports healthy', async () => {
    const v = venue(
      // The installed Relay finds an update ready and installs it.
      `fs.writeFileSync('updates/state', ${JSON.stringify('')} + process.env.TRIAL_STATE); process.exit(75);`,
      // The update passes its health check.
      `fs.writeFileSync('updates/state', fs.readFileSync('updates/state', 'utf8').replace('state=trial', 'state=ok')); stay();`,
    );
    const w = start(v, { TRIAL_STATE: v.trialState, TABLY_RELAY_TRIAL_SECONDS: '3' });
    await vi.waitFor(() => expect(v.runs()).toEqual(['installed', '2.0.0']), { timeout: 15_000 });
    // It logs that it runs just before it reports healthy.
    await vi.waitFor(() =>
      expect(v.state()).toMatchObject({ version: '2.0.0', state: 'ok', failed: '' }),
    );
    // Past the trial time it is still running, not rolled back.
    await new Promise((r) => setTimeout(r, 4_000));
    expect(v.runs()).toEqual(['installed', '2.0.0']);
    expect(w.exitCode).toBeNull();
  }, 30_000);

  it('rolls back an update that exits before reporting healthy, with the database from before it', async () => {
    const v = venue('stay();', 'process.exit(3);');
    writeFileSync(path.join(v.data, 'updates', 'state'), v.trialState);
    writeFileSync(v.db, 'written by 2.0.0');
    writeFileSync(`${v.db}-wal`, 'wal of 2.0.0');
    writeFileSync(v.backup, 'before the update');
    start(v);
    await vi.waitFor(() => expect(v.runs()).toEqual(['2.0.0', 'installed']), { timeout: 15_000 });
    expect(v.state()).toMatchObject({ version: '', state: 'ok', failed: '2.0.0' });
    expect(readFileSync(v.db, 'utf8')).toBe('before the update');
    expect(() => readFileSync(`${v.db}-wal`)).toThrow();
  }, 30_000);

  it('rolls back an update that stays silent past the trial time', async () => {
    const v = venue('stay();', 'stay();');
    writeFileSync(path.join(v.data, 'updates', 'state'), v.trialState);
    writeFileSync(v.db, 'written by 2.0.0');
    writeFileSync(v.backup, 'before the update');
    start(v, { TABLY_RELAY_TRIAL_SECONDS: '2' });
    await vi.waitFor(() => expect(v.runs()).toEqual(['2.0.0', 'installed']), { timeout: 15_000 });
    expect(v.state()).toMatchObject({ version: '', failed: '2.0.0' });
    expect(readFileSync(v.db, 'utf8')).toBe('before the update');
  }, 30_000);
});
