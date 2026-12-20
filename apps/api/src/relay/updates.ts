import { compareVersions, relayReleaseSchema, type RelayRelease } from '@tably/domain';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/*
 * Relay software updates (plan §10): releases are published as files in RELAY_UPDATES_DIR, each a bundle and its
 * manifest made by `pnpm --filter @tably/relay release`. The cloud does not check the signature (it has no use
 * for the release key): the Relay does, against the key it shipped with. A manifest without its bundle, or whose
 * bundle has another size, is skipped.
 */

export const bundleFile = (dir: string, version: string) =>
  path.join(dir, `tably-relay-${version}.bundle`);

/** The releases in `dir` that are complete, newest first. */
export function releasesIn(dir: string): RelayRelease[] {
  if (!existsSync(dir)) return [];
  const out: RelayRelease[] = [];
  for (const name of readdirSync(dir)) {
    if (!/^tably-relay-.+\.json$/.test(name)) continue;
    let parsed;
    try {
      parsed = relayReleaseSchema.safeParse(JSON.parse(readFileSync(path.join(dir, name), 'utf8')));
    } catch {
      continue;
    }
    if (!parsed.success || name !== `tably-relay-${parsed.data.version}.json`) continue;
    const bundle = bundleFile(dir, parsed.data.version);
    if (!existsSync(bundle) || statSync(bundle).size !== parsed.data.size) continue;
    out.push(parsed.data);
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

/** The newest release after `current`, if any. */
export function latestAfter(dir: string, current: string): RelayRelease | null {
  const [newest] = releasesIn(dir);
  return newest && compareVersions(newest.version, current) > 0 ? newest : null;
}
