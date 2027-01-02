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

/**
 * Something in front of Tably answered instead of Tably: Cloudflare Access's sign-in page on a private copy, or a
 * captive portal. Never a 4xx of Tably's: a refusal by it must not be taken for a decision about an order. The code is
 * not `RELAY_UNAUTHORIZED` either, so the Relay keeps its pairing.
 */
const notTably = (status: number) =>
  new CloudError(
    502,
    'NOT_TABLY',
    `Something in front of the Tably cloud answered instead of it (${status}): a sign-in page or a firewall. On a private copy, check RELAY_ACCESS_CLIENT_ID and RELAY_ACCESS_CLIENT_SECRET`,
  );

/** Tably's API always answers JSON (or a file it was asked for) and never sends anybody elsewhere. */
export function assertTably(res: Response): void {
  const type = res.headers.get('content-type') ?? '';
  if ((res.status >= 300 && res.status < 400) || type.startsWith('text/html'))
    throw notTably(res.status);
}

/** Calls to the cloud API: plain for pairing, signed with the Relay key once paired. */
export class CloudClient {
  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    /** Sent with every call: the key to a private copy's front door (`accessHeaders`). */
    private readonly extraHeaders: Record<string, string> = {},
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
    const headers: Record<string, string> = { ...this.extraHeaders };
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
    const res = await this.fetchImpl(`${this.apiUrl}${url}`, {
      method,
      headers,
      body: body || undefined,
      // Never followed: the headers hold this Relay's credential and must not go to another address.
      redirect: 'manual',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    assertTably(res);
    return res;
  }
}

function errorOf(res: Response, json: unknown): CloudError {
  const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)
    ?.error;
  // Every refusal of Tably's names its code.
  if (!err?.code && (res.status === 401 || res.status === 403)) return notTably(res.status);
  return new CloudError(
    res.status,
    err?.code ?? 'CLOUD_ERROR',
    err?.message ?? res.statusText,
    err?.details,
  );
}
