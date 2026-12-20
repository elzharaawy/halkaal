import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

/*
 * A Relay release bundle: the files of a release folder (relay/ and apps/) in one gzip, so Node unpacks it with
 * nothing but zlib. Layout before gzip: the magic line, a 4-byte big-endian header length, the JSON header (each
 * file's path and size, in order), then the files' bytes one after another. The bundle's SHA-256 is what the
 * release key signs (`relayUpdateSignedText`), so unpacking happens only after that check.
 */

const MAGIC = Buffer.from('TABLY-RELAY-BUNDLE 1\n');
/** Unpacked, a release is a few MB; this bounds a hostile header. */
const MAX_UNPACKED = 512 * 1024 * 1024;
const MAX_FILES = 20_000;

interface Entry {
  path: string;
  size: number;
}

function filesOf(root: string, dir = ''): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((d) => {
      const rel = dir ? `${dir}/${d.name}` : d.name;
      if (d.isDirectory()) return filesOf(root, rel);
      return d.isFile() ? [rel] : [];
    });
}

/** Pack the files under `root` (source maps left out). */
export function packBundle(root: string): Buffer {
  const files = filesOf(root).filter((f) => !f.endsWith('.map'));
  const entries: Entry[] = files.map((f) => ({ path: f, size: statSync(path.join(root, f)).size }));
  const header = Buffer.from(JSON.stringify(entries));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return gzipSync(
    Buffer.concat([MAGIC, length, header, ...files.map((f) => readFileSync(path.join(root, f)))]),
    { level: 9 },
  );
}

/** A relative path of plain names: no `..`, no root, no drive, no backslash, no empty part. */
function safePath(p: unknown): p is string {
  return (
    typeof p === 'string' &&
    p.length > 0 &&
    p.length < 500 &&
    !p.includes('\\') &&
    !p.includes('\0') &&
    !p.includes(':') &&
    p.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Unpack a bundle into `target` (which should be new and empty). Throws on anything malformed. */
export function unpackBundle(bundle: Buffer, target: string): string[] {
  const raw = gunzipSync(bundle, { maxOutputLength: MAX_UNPACKED });
  if (!raw.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a Relay bundle');
  const headerLength = raw.readUInt32BE(MAGIC.length);
  let at = MAGIC.length + 4;
  const entries = JSON.parse(raw.subarray(at, at + headerLength).toString('utf8')) as unknown;
  at += headerLength;
  if (!Array.isArray(entries) || entries.length > MAX_FILES) throw new Error('Bad bundle header');
  const root = path.resolve(target);
  const written: string[] = [];
  for (const e of entries as Partial<Entry>[]) {
    if (!safePath(e.path) || !Number.isSafeInteger(e.size) || (e.size ?? -1) < 0)
      throw new Error('Bad bundle entry');
    const file = path.resolve(root, e.path);
    if (!file.startsWith(root + path.sep))
      throw new Error(`Bundle entry outside the target: ${e.path}`);
    const end = at + e.size!;
    if (end > raw.length) throw new Error('Truncated bundle');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, raw.subarray(at, end));
    written.push(e.path);
    at = end;
  }
  if (at !== raw.length) throw new Error('Trailing data in bundle');
  return written;
}
