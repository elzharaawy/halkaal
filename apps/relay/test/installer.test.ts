import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildInstaller } from '../scripts/installer.mjs';

/*
 * The Windows setup (scripts/installer.mjs, service/Setup.cs), built from a small fake release with the C# compiler
 * that ships with Windows. Installing needs an administrator and changes the PC (a service, a firewall rule), so the
 * tests stop at what needs neither: /extract unpacks the payload, and /prepare-data runs the install's data-folder
 * steps (.env, rights) with this user standing in for the service account NT SERVICE\TablyRelay.
 */
describe.skipIf(process.platform !== 'win32')('Windows installer', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tably-installer-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let setup = '';
  const node = path.join(dir, 'fake-node.exe');

  it('builds a setup holding the Relay, the apps, node.exe, the service wrapper and the uninstaller', () => {
    const release = path.join(dir, 'release');
    const files = {
      'relay/main.js': 'console.log("relay")',
      'relay/migrations/0000_init.sql': 'select 1;',
      'apps/terminal/index.html': '<!doctype html><title>terminal</title>',
      'apps/kds/index.html': '<!doctype html><title>kds</title>',
      'apps/console/index.html': '<!doctype html><title>console</title>',
    };
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(release, file)), { recursive: true });
      writeFileSync(path.join(release, file), body);
    }
    // A stand-in for node.exe keeps the test fast; the real build copies the node running it.
    writeFileSync(node, 'not really node');

    const out = path.join(dir, 'out');
    mkdirSync(out);
    const built = buildInstaller({
      release,
      out,
      node,
      version: '1.2.3-beta.1',
      apiUrl: 'https://api.example.test',
    });
    setup = built.setup;
    const { signed } = built;
    expect(path.basename(setup)).toBe('TablyRelaySetup-1.2.3-beta.1.exe');
    expect(signed).toEqual([]);

    const target = path.join(dir, 'extracted');
    const r = spawnSync(setup, ['/extract', target], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    for (const [file, body] of Object.entries(files))
      expect(readFileSync(path.join(target, file), 'utf8')).toBe(body);
    expect(readFileSync(path.join(target, 'node/node.exe'), 'utf8')).toBe('not really node');
    for (const exe of ['TablyRelayService.exe', 'uninstall.exe'])
      expect(existsSync(path.join(target, exe))).toBe(true);

    // The version resource Windows shows in Properties > Details (and that signing keeps).
    const info = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$v = (Get-Item '${setup}').VersionInfo; "$($v.ProductName)|$($v.ProductVersion)|$($v.FileVersion)"`,
      ],
      { encoding: 'utf8' },
    );
    expect(info.stdout.trim()).toBe('Tably Relay|1.2.3-beta.1|1.2.3.0');

    // The uninstaller has no payload to extract, and bad arguments are refused quietly with code 2.
    const uninstaller = path.join(target, 'uninstall.exe');
    expect(spawnSync(uninstaller, ['/extract', path.join(dir, 'x')]).status).toBe(1);
    expect(spawnSync(setup, ['/quiet', '/nonsense']).status).toBe(2);
  }, 120_000);

  // ── The data folder: .env written before the service starts, and readable by the service account ──────────
  // The name setup uses (WindowsIdentity), from Windows itself: Turbo passes tests no USERNAME / USERDOMAIN.
  const user =
    process.platform === 'win32'
      ? spawnSync(
          'powershell.exe',
          ['-NoProfile', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().Name'],
          { encoding: 'utf8' },
        ).stdout.trim()
      : '';
  let n = 0;
  function prepare(exe: string, data: string, apiUrl: string) {
    const log = path.join(dir, `setup-${++n}.log`);
    const r = spawnSync(exe, ['/prepare-data', data, '/api-url', apiUrl, '/log', log], {
      encoding: 'utf8',
    });
    expect(r.status, existsSync(log) ? readFileSync(log, 'utf8') : r.stderr).toBe(0);
    return readFileSync(log, 'utf8');
  }
  /** As the Relay does at start, as this user (the stand-in for the service account). */
  const canRead = (file: string) =>
    spawnSync(process.execPath, ['-e', 'process.loadEnvFile(process.argv[1])', file]).status === 0;
  /** What setups before 0.1.1 ran: (OI)(CI) grants with /T leave the files in the folder with no rights at all. */
  const oldRights = (data: string) =>
    spawnSync('icacls.exe', [
      data,
      '/inheritance:r',
      '/grant:r',
      'SYSTEM:(OI)(CI)F',
      '*S-1-5-32-544:(OI)(CI)F',
      `${user}:(OI)(CI)M`,
      '/T',
      '/Q',
    ]).status;

  it('writes .env with the cloud address on a clean PC, readable by the service account', () => {
    const data = path.join(dir, 'clean');
    const log = prepare(setup, data, 'http://10.7.226.142:4000');
    const env = path.join(data, '.env');
    const text = readFileSync(env, 'utf8');
    expect(text).toContain('NODE_ENV=production\r\n');
    expect(text).toContain('RELAY_API_URL=http://10.7.226.142:4000\r\n');
    expect(text).toContain(
      `RELAY_DB_PATH=${path.join(data, 'data', 'relay.sqlite').replace(/\\/g, '/')}`,
    );
    expect(existsSync(path.join(data, 'data'))).toBe(true);
    expect(existsSync(path.join(data, 'logs'))).toBe(true);
    expect(log).toContain('Writing the Relay settings to');
    expect(log).toContain(`${user} can read ${env}`);
    expect(canRead(env)).toBe(true);
    // .env takes the folder's rights (inherited), so it stays readable whatever is added later.
    const acl = spawnSync('icacls.exe', [env], { encoding: 'utf8' }).stdout;
    expect(acl).toMatch(/NT AUTHORITY\\SYSTEM:\(I\)\(F\)/);
    expect(acl).toMatch(/BUILTIN\\Administrators:\(I\)\(F\)/);
    expect(acl.toLowerCase()).toContain(`${user.toLowerCase()}:(i)(m)`);
  }, 60_000);

  it('repairs a failed install, and a repair or an upgrade keeps the settings', () => {
    const data = path.join(dir, 'failed');
    mkdirSync(path.join(data, 'data'), { recursive: true });
    const env = path.join(data, '.env');
    const settings =
      'NODE_ENV=production\r\nRELAY_API_URL=http://10.7.226.142:4000\r\nRELAY_PORT=4100\r\n' +
      'RELAY_CONSOLE_PORT=4101\r\nRELAY_LAN_ADDRESS=10.7.233.208\r\n';
    writeFileSync(env, settings);
    // The second PC's state: the old setup's rights leave .env unreadable, which Node reports as ENOENT.
    expect(oldRights(data)).toBe(0);
    expect(canRead(env)).toBe(false);

    // Installing over it (another address offered, as a new download would): readable again, settings kept.
    const over = prepare(setup, data, 'https://api.example.test');
    expect(over).toContain('cannot be read (left so by an earlier setup): unlocking it');
    expect(over).toContain('Keeping the Relay settings');
    expect(canRead(env)).toBe(true);
    expect(readFileSync(env, 'utf8')).toBe(settings);

    // Running the same setup again (a repair) changes nothing.
    prepare(setup, data, 'https://api.example.test');
    expect(readFileSync(env, 'utf8')).toBe(settings);
    expect(canRead(env)).toBe(true);

    // A newer setup (an upgrade) keeps them too.
    const out = path.join(dir, 'out-upgrade');
    mkdirSync(out);
    const newer = buildInstaller({
      release: path.join(dir, 'release'),
      out,
      node,
      version: '1.2.4',
      apiUrl: 'https://api.example.test',
    }).setup;
    prepare(newer, data, 'https://api.example.test');
    expect(readFileSync(env, 'utf8')).toBe(settings);
    expect(canRead(env)).toBe(true);
  }, 120_000);

  it('adds the cloud address to a .env that lacks it, keeping the rest', () => {
    const data = path.join(dir, 'no-url');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, '.env'), 'NODE_ENV=production\r\nRELAY_PORT=4100\r\n');
    expect(prepare(setup, data, 'http://10.7.226.142:4000')).toContain(
      'Adding the Tably cloud address',
    );
    expect(readFileSync(path.join(data, '.env'), 'utf8')).toBe(
      'NODE_ENV=production\r\nRELAY_PORT=4100\r\n\r\nRELAY_API_URL=http://10.7.226.142:4000\r\n',
    );
  }, 60_000);
});
