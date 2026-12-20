/*
 * Making a signed Relay release for automatic updates (updates.ts).
 *
 *   pnpm --filter @tably/relay release --new-key <file>    once: an ed25519 release key (keep it offline, like the CA)
 *   pnpm build
 *   RELAY_RELEASE_KEY=<file> pnpm --filter @tably/relay installer     the setup, carrying the public key
 *   RELAY_RELEASE_KEY=<file> pnpm --filter @tably/relay release       release/updates/tably-relay-<version>.*
 *
 * Copy the .bundle and .json to the cloud's RELAY_UPDATES_DIR. Relays installed with that key download it, check it
 * and install it when they are quiet. Bump apps/relay/package.json's version for every release.
 */
import { relayUpdateSignedText, type RelayRelease } from '@tably/domain';
import { execFileSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { packBundle } from './bundle';

/** The public key PEM a build ships with (relay/update-key.pem). */
export const publicPem = (privateKey: KeyObject): string =>
  createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }) as string;

/**
 * Bundle and sign the release folder (relay/ and apps/; relay/update-key.pem must be the key's public half, so the
 * new version keeps accepting updates signed with it). Writes `tably-relay-<version>.bundle` and `.json` to `out`.
 */
export function makeRelease(opts: {
  release: string;
  out: string;
  version: string;
  privateKey: KeyObject;
  now?: Date;
}): RelayRelease & { bundle: string; manifest: string } {
  const shipped = path.join(opts.release, 'relay', 'update-key.pem');
  if (!existsSync(shipped) || readFileSync(shipped, 'utf8') !== publicPem(opts.privateKey))
    throw new Error(
      `${shipped} is missing or is not this release key's public half: make the release folder with RELAY_RELEASE_KEY set.`,
    );
  const bytes = packBundle(opts.release);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const release: RelayRelease = {
    version: opts.version,
    sha256,
    size: bytes.length,
    signature: sign(
      null,
      Buffer.from(relayUpdateSignedText(opts.version, sha256)),
      opts.privateKey,
    ).toString('base64'),
    createdAt: (opts.now ?? new Date()).toISOString(),
  };
  mkdirSync(opts.out, { recursive: true });
  const bundle = path.join(opts.out, `tably-relay-${opts.version}.bundle`);
  const manifest = path.join(opts.out, `tably-relay-${opts.version}.json`);
  writeFileSync(bundle, bytes);
  writeFileSync(manifest, `${JSON.stringify(release, null, 2)}\n`);
  return { ...release, bundle, manifest };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { values } = parseArgs({ options: { 'new-key': { type: 'string' } } });
  if (values['new-key']) {
    const file = path.resolve(values['new-key']);
    if (existsSync(file)) throw new Error(`${file} exists: not overwriting a release key.`);
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    console.info(
      `Release key written to ${file}. Keep it offline and backed up: Relays installed with its public half only accept releases signed with it.\n\n${publicPem(privateKey)}`,
    );
    return;
  }
  const keyFile = process.env.RELAY_RELEASE_KEY;
  if (!keyFile) throw new Error('Set RELAY_RELEASE_KEY to the release key file (see --new-key).');
  // The release folder, with the public key next to main.js (package.mjs writes it from RELAY_RELEASE_KEY).
  execFileSync(process.execPath, [path.join(root, 'scripts', 'package.mjs')], { stdio: 'inherit' });
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  const r = makeRelease({
    release: path.join(root, 'release', 'tably-relay'),
    out: path.join(root, 'release', 'updates'),
    version,
    privateKey: createPrivateKey(readFileSync(keyFile, 'utf8')),
  });
  console.info(
    `Relay release ${version}: ${r.bundle} (${r.size} bytes, sha256 ${r.sha256})\nCopy it and ${path.basename(r.manifest)} to the cloud's RELAY_UPDATES_DIR.`,
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  main();
