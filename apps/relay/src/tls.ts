import { relayCertificateSchema, relayHostname, type RelayCertificate } from '@tably/domain';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import type { CloudClient, RelayKeys } from './cloud';
import type { RelayDb } from './db';
import { deleteMeta, getMeta, setMeta } from './meta';

/** Ask for a new certificate this long before the current one runs out (they last 90 days). */
export const CERT_RENEW_BEFORE_MS = 30 * 86_400_000;

/**
 * HTTPS on the venue network (plan §12). The Relay makes its own ECDSA P-256 TLS key and keeps it in SQLite;
 * once paired it asks the cloud (signed) for a certificate for its own name, `*.r<device id>.<domain>`, sending
 * only the public key, and renews it 30 days before it ends. Both survive restarts, so the Relay serves HTTPS
 * offline with what it last got.
 */
export class RelayTls {
  private constructor(
    private readonly db: RelayDb,
    private key: string,
    public cert: RelayCertificate | null,
  ) {}

  /** Writes take their turn with the live data's transactions (set to Store.alone once the store exists). */
  alone: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn();

  /** Called with the key and certificate whenever a new certificate arrives. */
  onChange: ((key: string, cert: string) => void) | null = null;

  static async load(db: RelayDb): Promise<RelayTls> {
    let key = await getMeta(db, 'tls_key');
    if (!key) {
      key = newKey();
      await setMeta(db, 'tls_key', key);
    }
    const saved = await getMeta(db, 'tls_cert');
    const parsed = saved ? relayCertificateSchema.safeParse(JSON.parse(saved)) : null;
    return new RelayTls(db, key, parsed?.success ? parsed.data : null);
  }

  /** What an https server needs; without a certificate yet, nothing (handshakes fail until one arrives). */
  get secureOptions(): { key: string; cert: string } | Record<string, never> {
    return this.cert ? { key: this.key, cert: this.cert.certificate } : {};
  }

  /** The hostname tablets use at this LAN address, once there is a certificate. */
  hostname(address: string): string | null {
    return this.cert ? relayHostname(this.cert.name, address) : null;
  }

  /** Get a certificate when there is none or it ends within 30 days. True when a new one arrived. */
  async ensure(
    cloud: CloudClient,
    signedBy: { keys: RelayKeys; credential: string },
    now = Date.now(),
  ): Promise<boolean> {
    if (this.cert && Date.parse(this.cert.notAfter) - now > CERT_RENEW_BEFORE_MS) return false;
    const publicKey = createPublicKey(this.key).export({ format: 'pem', type: 'spki' }).toString();
    const cert = relayCertificateSchema.parse(
      await cloud.request('POST', '/relay/certificate', { body: { publicKey }, signedBy }),
    );
    await this.alone(() => setMeta(this.db, 'tls_cert', JSON.stringify(cert)));
    this.cert = cert;
    this.onChange?.(this.key, cert.certificate);
    return true;
  }

  /** Revoked in HQ: the certificate names the old pairing, so forget it and use a new key next time. */
  async clear(): Promise<void> {
    const key = newKey();
    await this.alone(async () => {
      await deleteMeta(this.db, 'tls_cert');
      await setMeta(this.db, 'tls_key', key);
    });
    this.key = key;
    this.cert = null;
  }
}

function newKey(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
}
