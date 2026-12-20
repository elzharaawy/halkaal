// Makes the folder a venue PC needs to run the Relay as a Windows service: release/tably-relay with
//   relay/    the self-contained Relay build (dist/: main.js and its SQLite migrations)
//   apps/     the terminal, kitchen screen and console builds it serves
//   service/  the service wrapper source and install.ps1 / uninstall.ps1
// Run `pnpm build` first. Copy the folder to the PC and run service\install.ps1 as an administrator.
import { cpSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const appsDir = path.dirname(root);
const out = path.join(root, 'release', 'tably-relay');

const parts = [
  [path.join(root, 'dist'), 'relay'],
  [path.join(appsDir, 'terminal', 'dist'), 'apps/terminal'],
  [path.join(appsDir, 'kds', 'dist'), 'apps/kds'],
  [path.join(appsDir, 'relay-console', 'dist'), 'apps/console'],
  [path.join(root, 'service'), 'service'],
];
const missing = parts.filter(([from]) => !existsSync(from)).map(([from]) => from);
if (missing.length) {
  console.error(`Missing builds (run \`pnpm build\` first):\n  ${missing.join('\n  ')}`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
for (const [from, to] of parts)
  cpSync(from, path.join(out, to), {
    recursive: true,
    // Source maps stay out of the venue copy.
    filter: (file) => !file.endsWith('.map'),
  });
console.info(
  `Relay release ready: ${out}\nOn the venue PC (administrator): service\\install.ps1 -ApiUrl <cloud API URL>`,
);
