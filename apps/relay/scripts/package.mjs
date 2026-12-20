// Makes the Relay release folder: release/tably-relay with
//   relay/    the self-contained Relay build (dist/: main.js and its SQLite migrations)
//   apps/     the terminal, kitchen screen and console builds it serves (the Relay finds them next to relay/)
// Run `pnpm build` first. `pnpm --filter @tably/relay installer` turns it into the Windows setup (installer.mjs);
// the folder also runs as it is: node relay/main.js.
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// Automatic updates: the release key's public half goes next to main.js (src/updates.ts). Without it the build
// installs no updates. RELAY_RELEASE_KEY is the private key file (src/release.ts makes one).
let updates = 'automatic updates off (set RELAY_RELEASE_KEY)';
if (process.env.RELAY_RELEASE_KEY) {
  const key = createPrivateKey(readFileSync(process.env.RELAY_RELEASE_KEY, 'utf8'));
  if (key.asymmetricKeyType !== 'ed25519')
    throw new Error('RELAY_RELEASE_KEY must be an ed25519 key');
  writeFileSync(
    path.join(out, 'relay', 'update-key.pem'),
    createPublicKey(key).export({ type: 'spki', format: 'pem' }),
  );
  updates = 'accepts updates signed with RELAY_RELEASE_KEY';
}
console.info(`Relay release ready: ${out} (${updates})`);
