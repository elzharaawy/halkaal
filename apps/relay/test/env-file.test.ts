import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadEnvFile } from '../src/env-file';

const dir = mkdtempSync(path.join(tmpdir(), 'tably-env-'));
// This user, from Windows itself: Turbo passes tests no USERNAME.
const me =
  process.platform === 'win32'
    ? execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().Name'],
        { encoding: 'utf8' },
      ).trim()
    : '';
afterAll(() => {
  unlock(path.join(dir, 'locked', '.env'));
  rmSync(dir, { recursive: true, force: true });
});

function lock(file: string) {
  if (process.platform === 'win32')
    execFileSync('icacls.exe', [file, '/deny', `${me}:(R)`], { stdio: 'ignore' });
  else chmodSync(file, 0o000);
}
function unlock(file: string) {
  try {
    if (process.platform === 'win32')
      execFileSync('icacls.exe', [file, '/remove:d', me], { stdio: 'ignore' });
    else chmodSync(file, 0o600);
  } catch {
    // Already gone.
  }
}
function folder(name: string, env?: string) {
  const d = path.join(dir, name);
  mkdirSync(d, { recursive: true });
  if (env !== undefined) writeFileSync(path.join(d, '.env'), env);
  return d;
}

describe('the Relay settings file', () => {
  it('loads .env from the data folder', () => {
    const loaded: string[] = [];
    const d = folder('present', 'RELAY_API_URL=http://10.0.0.1:4000\n');
    expect(loadEnvFile(d, { required: true }, (f) => loaded.push(f))).toEqual({
      ok: true,
      file: path.join(d, '.env'),
    });
    expect(loaded).toEqual([path.join(d, '.env')]);
  });

  it('says plainly that an installed Relay has no settings file', () => {
    const d = folder('missing');
    const r = loadEnvFile(d, { required: true }, () => {
      throw new Error('not loaded');
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.file).toBe(path.join(d, '.env'));
      expect(r.message).toMatch(/is missing.*RELAY_API_URL.*run the Tably Relay setup again/s);
    }
  });

  it('is optional in development', () => {
    expect(loadEnvFile(folder('dev'), { required: false }, () => undefined)).toEqual({
      ok: true,
      file: null,
    });
  });

  // Root reads any file, so the unreadable case means nothing there.
  it.skipIf(process.getuid?.() === 0)(
    'tells an unreadable file from a missing one (loadEnvFile says ENOENT for both)',
    () => {
      const d = folder('locked', 'RELAY_API_URL=http://10.0.0.1:4000\n');
      lock(path.join(d, '.env'));
      const r = loadEnvFile(d, { required: true }, () => {
        throw new Error('not loaded');
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/Cannot read .*\(E(PERM|ACCES)\).*service account/s);
    },
  );
});
