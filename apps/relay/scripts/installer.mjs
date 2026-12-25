// Builds the Windows installer for the Relay: release/TablyRelaySetup-<version>.exe (Windows only: it uses the
// .NET Framework C# compiler and tar.exe that ship with Windows, so nothing is downloaded).
//
//   pnpm build
//   pnpm --filter @tably/relay installer [--api-url https://api.tably.app] [--node C:\path\to\node.exe]
//
// The setup holds the release (relay\ and apps\ from `package`), node.exe (the one running this script unless
// --node or RELAY_NODE_EXE says otherwise), the service wrapper and uninstall.exe. Every .exe it makes carries a
// version resource and is signed when RELAY_SIGNTOOL_ARGS is set, e.g.
//   RELAY_SIGNTOOL_ARGS='/fd sha256 /tr http://timestamp.example /td sha256 /sha1 <certificate thumbprint>'
// (signtool from RELAY_SIGNTOOL, else the newest Windows SDK one). service/Setup.cs says what the setup does.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MIN_NODE = [22, 18, 0];

/** The .NET Framework 4 C# compiler (C# 5) that every Windows 10/11 has. */
export function findCsc() {
  const csc = path.join(
    process.env.WINDIR ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  if (!existsSync(csc)) throw new Error(`The .NET Framework C# compiler was not found (${csc}).`);
  return csc;
}

function run(file, args, opts = {}) {
  const r = spawnSync(file, args, { encoding: 'utf8', ...opts });
  if (r.status !== 0)
    throw new Error(
      `${path.basename(file)} failed (${r.status ?? r.error?.message}):\n${r.stdout ?? ''}${r.stderr ?? ''}`,
    );
  return r.stdout;
}

/** 1.2.3-beta.1 -> 1.2.3.0 (a Windows file version is four numbers). */
const fileVersion = (v) => {
  const [a = '0', b = '0', c = '0'] = v.split(/[-+]/)[0].split('.');
  return `${Number(a)}.${Number(b)}.${Number(c)}.0`;
};
const cs = (s) => JSON.stringify(s);

function findSigntool() {
  if (process.env.RELAY_SIGNTOOL) return process.env.RELAY_SIGNTOOL;
  const kits = path.join(process.env['ProgramFiles(x86)'] ?? '', 'Windows Kits', '10', 'bin');
  const found = existsSync(kits)
    ? readdirSync(kits)
        .filter((d) => /^\d+\./.test(d))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .reverse()
        .map((d) => path.join(kits, d, 'x64', 'signtool.exe'))
        .find((f) => existsSync(f))
    : undefined;
  if (!found)
    throw new Error(
      'RELAY_SIGNTOOL_ARGS is set but signtool.exe was not found: set RELAY_SIGNTOOL.',
    );
  return found;
}

/** Authenticode-sign `file` when RELAY_SIGNTOOL_ARGS is set; returns whether it did. */
function sign(file) {
  const args = process.env.RELAY_SIGNTOOL_ARGS;
  if (!args) return false;
  const r = spawnSync(`"${findSigntool()}" sign ${args} "${file}"`, {
    shell: true,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`Signing ${file} failed:\n${r.stdout}${r.stderr}`);
  return true;
}

/**
 * Build the setup from a release folder (relay\ and apps\). Returns the setup's path. Exported for the test, which
 * builds one from a small fake release.
 */
export function buildInstaller({ release, out, node, version, apiUrl = '' }) {
  const csc = findCsc();
  for (const part of [
    'relay/main.js',
    'apps/terminal/index.html',
    'apps/kds/index.html',
    'apps/console/index.html',
  ])
    if (!existsSync(path.join(release, part)))
      throw new Error(
        `${part} is missing from ${release}: run \`pnpm build\` and \`pnpm --filter @tably/relay package\`.`,
      );
  const work = path.join(out, 'installer-work');
  const payload = path.join(work, 'payload');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(payload, { recursive: true });
  cpSync(path.join(release, 'relay'), path.join(payload, 'relay'), { recursive: true });
  cpSync(path.join(release, 'apps'), path.join(payload, 'apps'), { recursive: true });
  mkdirSync(path.join(payload, 'node'));
  cpSync(node, path.join(payload, 'node', 'node.exe'));
  const license = path.join(path.dirname(node), 'LICENSE');
  if (existsSync(license)) cpSync(license, path.join(payload, 'node', 'LICENSE'));

  // What the programs know about this build, and their version resource (shown in Properties > Details).
  const build = path.join(work, 'Build.cs');
  writeFileSync(
    build,
    [
      'using System.Reflection;',
      '[assembly: AssemblyCompany("Tably")]',
      '[assembly: AssemblyProduct("Tably Relay")]',
      `[assembly: AssemblyCopyright("Tably")]`,
      `[assembly: AssemblyVersion(${cs(fileVersion(version))})]`,
      `[assembly: AssemblyFileVersion(${cs(fileVersion(version))})]`,
      `[assembly: AssemblyInformationalVersion(${cs(version)})]`,
      'static class Build {',
      `  public const string Version = ${cs(version)};`,
      `  public const string DefaultApiUrl = ${cs(apiUrl)};`,
      '}',
      '',
    ].join('\n'),
  );
  const service = path.join(root, 'service');
  const common = ['-nologo', '-optimize+', '-platform:anycpu', '-warnaserror+'];
  const setupRefs = [
    '-reference:System.ServiceProcess.dll',
    '-reference:System.Windows.Forms.dll',
    '-reference:System.Drawing.dll',
    '-reference:System.IO.Compression.dll',
    '-reference:System.IO.Compression.FileSystem.dll',
    `-win32manifest:${path.join(service, 'setup.manifest')}`,
  ];
  const signed = [];
  const compile = (outFile, args) => {
    run(csc, [...common, `-out:${outFile}`, ...args]);
    if (sign(outFile)) signed.push(path.basename(outFile));
  };

  compile(path.join(payload, 'TablyRelayService.exe'), [
    '-target:exe',
    '-reference:System.ServiceProcess.dll',
    path.join(service, 'TablyRelayService.cs'),
    build,
  ]);
  // The same program without a payload is the uninstaller.
  compile(path.join(payload, 'uninstall.exe'), [
    '-target:winexe',
    ...setupRefs,
    path.join(service, 'Setup.cs'),
    build,
  ]);

  const zip = path.join(work, 'payload.zip');
  // Windows' own bsdtar writes zip (a tar.exe from Git on PATH would not).
  const tar = path.join(process.env.WINDIR ?? 'C:\\Windows', 'System32', 'tar.exe');
  run(tar, ['-a', '-cf', zip, '-C', payload, ...readdirSync(payload)]);

  const setup = path.join(out, `TablyRelaySetup-${version}.exe`);
  rmSync(setup, { force: true });
  compile(setup, [
    '-target:winexe',
    ...setupRefs,
    `-resource:${zip},payload.zip`,
    path.join(service, 'Setup.cs'),
    build,
  ]);
  rmSync(work, { recursive: true, force: true });
  return { setup, signed };
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  if (process.platform !== 'win32') {
    console.error(
      'The Relay installer is built on Windows (it uses the C# compiler that ships with Windows).',
    );
    process.exit(1);
  }
  const { values } = parseArgs({
    options: { 'api-url': { type: 'string' }, node: { type: 'string' } },
  });
  const node = values.node ?? process.env.RELAY_NODE_EXE ?? process.execPath;
  const nodeVersion = run(node, ['-p', 'process.versions.node']).trim();
  const tooOld = nodeVersion
    .split('.')
    .map(Number)
    .reduce((acc, n, i) => (acc !== 0 ? acc : n - (MIN_NODE[i] ?? 0)), 0);
  if (tooOld < 0)
    throw new Error(`Node ${nodeVersion} is too old for the Relay (needs ${MIN_NODE.join('.')}).`);
  // Venues run the bundled node.exe for years: only a long-term support release (Node 25 was not one).
  const lts = run(node, ['-p', "process.release.lts || ''"]).trim();
  if (!lts)
    throw new Error(
      `Node ${nodeVersion} is not a long-term support release: give an LTS node.exe with --node or RELAY_NODE_EXE.`,
    );

  // The release folder first (relay\ and apps\), as `pnpm --filter @tably/relay package` makes it.
  run(process.execPath, [path.join(root, 'scripts', 'package.mjs')], { stdio: 'inherit' });
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const { setup, signed } = buildInstaller({
    release: path.join(root, 'release', 'tably-relay'),
    out: path.join(root, 'release'),
    node,
    version,
    apiUrl: values['api-url'] ?? process.env.RELAY_INSTALLER_API_URL ?? '',
  });
  const sha256 = createHash('sha256').update(readFileSync(setup)).digest('hex');
  console.info(
    [
      `Relay installer ready: ${setup}`,
      `  version ${version}, Node ${nodeVersion} (LTS ${lts}), sha256 ${sha256}`,
      signed.length
        ? `  signed: ${signed.join(', ')}`
        : '  not signed (set RELAY_SIGNTOOL_ARGS to sign every .exe)',
      'On the venue PC: run it (it asks for administrator rights), or silently:',
      '  TablyRelaySetup.exe /quiet /api-url <Tably cloud API address> /log setup.log',
    ].join('\n'),
  );
}
