import {
  RELAY_SIGNATURE_HEADER,
  RELAY_TIMESTAMP_HEADER,
  relaySignedText,
  type RelayIdentity,
} from '@tably/domain';
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import type { RelayDb } from './db';
import { deleteMeta, getMeta, setMeta } from './meta';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface RelayKeys {
  privateKey: KeyObject;
  /** SPKI DER, base64: what the cloud stores to check signatures. */
  publicKey: string;
}

/** The Relay's ed25519 key pair, made once and kept in SQLite. */
export async function loadKeys(db: RelayDb): Promise<RelayKeys> {
  const stored = await getMeta(db, 'private_key');
  if (stored) {
    const privateKey = createPrivateKey({
      key: Buffer.from(stored, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    return { privateKey, publicKey: (await getMeta(db, 'public_key'))! };
  }
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  await setMeta(
    db,
    'private_key',
    pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  );
  await setMeta(db, 'public_key', publicKey);
  return { privateKey: pair.privateKey, publicKey };
}

export interface Pairing {
  credential: string;
  identity: RelayIdentity;
}

export async function loadPairing(db: RelayDb): Promise<Pairing | null> {
  const credential = await getMeta(db, 'credential');
  const identity = await getMeta(db, 'identity');
  return credential && identity ? { credential, identity: JSON.parse(identity) } : null;
}

export async function savePairing(db: RelayDb, pairing: Pairing): Promise<void> {
  await setMeta(db, 'credential', pairing.credential);
  await setMeta(db, 'identity', JSON.stringify(pairing.identity));
}

/** Forget the pairing (the cloud revoked this Relay): it will ask for a new code. */
export async function clearPairing(db: RelayDb): Promise<void> {
  await deleteMeta(db, 'credential', 'identity');
}

export class CloudError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Calls to the cloud API: plain for pairing, signed with the Relay key once paired. */
export class CloudClient {
  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request<T>(
    method: string,
    path: string,
    opts: {
      body?: unknown;
      signedBy?: { keys: RelayKeys; credential: string };
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const res = await this.send(method, path, opts);
    const text = await res.text();
    const json = text ? (JSON.parse(text) as unknown) : null;
    if (!res.ok) throw errorOf(res, json);
    return json as T;
  }

  /** A signed GET of a file (a release bundle), as bytes. */
  async download(
    path: string,
    signedBy: { keys: RelayKeys; credential: string },
    timeoutMs = 300_000,
  ): Promise<Buffer> {
    const res = await this.send('GET', path, { signedBy, timeoutMs });
    if (!res.ok) {
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        // not an API error body
      }
      throw errorOf(res, json);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  private async send(
    method: string,
    path: string,
    opts: {
      body?: unknown;
      signedBy?: { keys: RelayKeys; credential: string };
      timeoutMs?: number;
    },
  ): Promise<Response> {
    const body = opts.body === undefined ? '' : JSON.stringify(opts.body);
    const url = `/api/v1${path}`;
    const headers: Record<string, string> = {};
    if (body) headers['content-type'] = 'application/json';
    if (opts.signedBy) {
      const timestamp = String(Date.now());
      headers['x-device-token'] = opts.signedBy.credential;
      headers[RELAY_TIMESTAMP_HEADER] = timestamp;
      headers[RELAY_SIGNATURE_HEADER] = sign(
        null,
        Buffer.from(relaySignedText(method, url, timestamp, sha256(body))),
        opts.signedBy.keys.privateKey,
      ).toString('base64');
    }
    return this.fetchImpl(`${this.apiUrl}${url}`, {
      method,
      headers,
      body: body || undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  }
}

function errorOf(res: Response, json: unknown): CloudError {
  const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)
    ?.error;
  return new CloudError(
    res.status,
    err?.code ?? 'CLOUD_ERROR',
    err?.message ?? res.statusText,
    err?.details,
  );
}
