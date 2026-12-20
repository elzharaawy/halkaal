import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildInstaller } from '../scripts/installer.mjs';

/*
 * The Windows setup (scripts/installer.mjs, service/Setup.cs), built from a small fake release with the C# compiler
 * that ships with Windows. Installing needs an administrator and changes the PC (a service, a firewall rule), so the
 * test stops at what the setup holds: /extract unpacks its payload without administrator rights.
 */
describe.skipIf(process.platform !== 'win32')('Windows installer', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tably-installer-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
    const node = path.join(dir, 'fake-node.exe');
    writeFileSync(node, 'not really node');

    const out = path.join(dir, 'out');
    mkdirSync(out);
    const { setup, signed } = buildInstaller({
      release,
      out,
      node,
      version: '1.2.3-beta.1',
      apiUrl: 'https://api.example.test',
    });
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
});
