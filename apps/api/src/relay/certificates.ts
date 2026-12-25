import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  X509Certificate,
} from 'node:crypto';

/*
 * TLS certificates for Relays on the venue network (plan §12). Each Relay gets a certificate for its own wildcard
 * name, `*.r<device id>.<RELAY_DOMAIN>`, and serves tablets at `<a-b-c-d>.r<device id>.<RELAY_DOMAIN>` (the LAN
 * address in the first label; DNS answers that address). The Relay keeps its private key: it sends only the public
 * key, in a signed request, so the cloud never holds a Relay's TLS key.
 *
 * The issuer here is a Tably CA (ECDSA P-256) whose certificate and key come from the environment. A public CA
 * (ACME DNS-01 for the same names) can replace it behind `RelayCertificateIssuer` without changing the Relay.
 * Node can parse and verify certificates but not build them, so the few DER structures needed are built below.
 */

export const RELAY_CERT_DAYS = 90;

export interface IssuedCertificate {
  /** The wildcard the certificate covers, e.g. `*.r0190....venue.tably.app`. */
  name: string;
  certificate: string;
  /** The issuing CA certificate (to install on tablets while the CA is a private one). */
  ca: string;
  notAfter: string;
}

export interface RelayCertificateIssuer {
  issue(deviceId: string, publicKeyPem: string): IssuedCertificate;
}

/** The DNS label of a Relay: `r` + its device id without dashes (unique, 33 characters). */
export function relayLabel(deviceId: string): string {
  return `r${deviceId.replaceAll('-', '').toLowerCase()}`;
}

// ─── DER ──────────────────────────────────────────────────────────────────────

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}

const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const set = (...parts: Buffer[]) => der(0x31, ...parts);
const octets = (b: Buffer) => der(0x04, b);
const bits = (b: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), b);
const bool = (v: boolean) => der(0x01, Buffer.from([v ? 0xff : 0x00]));
const explicit = (n: number, inner: Buffer) => der(0xa0 + n, inner);

function integer(b: Buffer): Buffer {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0 && (b[i + 1]! & 0x80) === 0) i++;
  const v = b.subarray(i);
  return der(0x02, (v[0]! & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), v]) : v);
}

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [a! * 40 + b!];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
}

/** UTCTime (years 1950-2049) as RFC 5280 asks, GeneralizedTime after. */
function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
  return d.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(iso.slice(2)))
    : der(0x18, Buffer.from(iso));
}

const commonName = (cn: string) =>
  seq(set(seq(oid('2.5.4.3'), der(0x0c, Buffer.from(cn, 'utf8')))));

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

const extension = (id: string, critical: boolean, value: Buffer) =>
  critical ? seq(oid(id), bool(true), octets(value)) : seq(oid(id), octets(value));

/** SHA-1 of the subject public key bits (RFC 5280 key identifier, method 1). */
function keyId(spkiDer: Buffer): Buffer {
  // SubjectPublicKeyInfo = SEQUENCE { AlgorithmIdentifier, BIT STRING }: the BIT STRING is the last element.
  const key = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  const raw = key.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(raw.x!, 'base64url'),
    Buffer.from(raw.y!, 'base64url'),
  ]);
  return createHash('sha1').update(point).digest();
}

const NAME_CONSTRAINTS = '2.5.29.30';

/**
 * nameConstraints: permit only `domain` and its subdomains (dNSName), and exclude every IPv4 and IPv6 address, so a
 * certificate this CA signs for any other name or for an IP is refused by clients (RFC 5280 4.2.1.10).
 */
function nameConstraints(domain: string): Buffer {
  const subtree = (name: Buffer) => seq(name);
  return seq(
    der(0xa0, subtree(der(0x82, Buffer.from(domain, 'ascii')))),
    der(
      0xa1,
      subtree(der(0x87, Buffer.alloc(8))), // 0.0.0.0/0
      subtree(der(0x87, Buffer.alloc(32))), // ::/0
    ),
  );
}

/**
 * Low level: builds and signs a certificate as given, with no checks on the names. Everything real goes through
 * `createRelayCa` and `caIssuer`; tests use this to sign what the issuer never would.
 */
export function signCertificate(opts: {
  subject: string;
  issuer: string;
  publicKey: KeyObject;
  signingKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
  ca: boolean;
  dnsName?: string;
  authorityKeyId?: Buffer;
  /** CA only: limit it to this DNS domain (name constraints). */
  permittedDomain?: string;
}): string {
  const spki = opts.publicKey.export({ format: 'der', type: 'spki' });
  const serial = randomBytes(16);
  serial[0]! &= 0x7f;
  const exts = [
    extension('2.5.29.19', true, opts.ca ? seq(bool(true), integer(Buffer.from([0]))) : seq()),
    // keyUsage: keyCertSign + cRLSign for the CA, digitalSignature for a server.
    extension(
      '2.5.29.15',
      true,
      opts.ca ? bits(Buffer.from([0x06]), 1) : bits(Buffer.from([0x80]), 7),
    ),
    extension('2.5.29.14', false, octets(keyId(spki))),
  ];
  if (opts.ca && opts.permittedDomain)
    exts.push(extension(NAME_CONSTRAINTS, true, nameConstraints(opts.permittedDomain)));
  if (opts.authorityKeyId)
    exts.push(extension('2.5.29.35', false, seq(der(0x80, opts.authorityKeyId))));
  if (!opts.ca) {
    exts.push(extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))));
    exts.push(extension('2.5.29.17', false, seq(der(0x82, Buffer.from(opts.dnsName!, 'ascii')))));
  }
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_SHA256,
    commonName(opts.issuer),
    seq(time(opts.notBefore), time(opts.notAfter)),
    commonName(opts.subject),
    spki,
    explicit(3, seq(...exts)),
  );
  const signature = sign('sha256', tbs, { key: opts.signingKey, dsaEncoding: 'der' });
  const body = seq(tbs, ECDSA_SHA256, bits(signature)).toString('base64');
  return `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}

function assertP256(key: KeyObject, what: string): void {
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error(`${what} must be an ECDSA P-256 key`);
}

const DOMAIN =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * A new Tably CA for Relay certificates (dev, tests, or to make the production one offline), limited by name
 * constraints to `domain` (RELAY_DOMAIN): even with its key, it cannot make a certificate that clients accept for
 * any other site, or for an IP address.
 */
export function createRelayCa(opts: { domain: string; name?: string; years?: number }): {
  cert: string;
  key: string;
} {
  const { domain, name = 'Tably Relay CA', years = 10 } = opts;
  if (!DOMAIN.test(domain)) throw new Error(`Not a DNS domain: ${domain}`);
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const notBefore = new Date(Date.now() - 60_000);
  const notAfter = new Date(notBefore.getTime() + years * 365 * 86_400_000);
  const cert = signCertificate({
    subject: name,
    issuer: name,
    publicKey,
    signingKey: privateKey,
    notBefore,
    notAfter,
    ca: true,
    permittedDomain: domain,
  });
  return { cert, key: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string };
}

/** The issuer backed by a CA certificate and key (PEM), checked once when the API starts. */
export function caIssuer(opts: {
  cert: string;
  key: string;
  domain: string;
}): RelayCertificateIssuer {
  const ca = new X509Certificate(opts.cert);
  const caKey = createPrivateKey(opts.key);
  assertP256(caKey, 'RELAY_CA_KEY');
  if (!ca.ca) throw new Error('RELAY_CA_CERT is not a CA certificate');
  if (!ca.checkPrivateKey(caKey)) throw new Error('RELAY_CA_KEY does not match RELAY_CA_CERT');
  // Tablets trust this CA for everything it signs, so it must be limited to the Relay domain (plan §12).
  const permitted = permittedDomains(ca.raw);
  if (permitted?.length !== 1 || permitted[0] !== opts.domain)
    throw new Error(
      `RELAY_CA_CERT must be limited to RELAY_DOMAIN (${opts.domain}) by a name constraint, and to nothing else ` +
        `(it permits ${permitted ? permitted.join(', ') || 'no names' : 'every name'}). ` +
        'Make one with `pnpm --filter @tably/api relay:ca <domain>`.',
    );
  const issuerName = ca.subject.replace(/^CN=/, '');
  const authorityKeyId = keyId(ca.publicKey.export({ format: 'der', type: 'spki' }));
  return {
    issue(deviceId, publicKeyPem) {
      const publicKey = createPublicKey(publicKeyPem);
      assertP256(publicKey, 'The Relay key');
      const name = `*.${relayLabel(deviceId)}.${opts.domain}`;
      const notBefore = new Date(Date.now() - 60_000);
      const notAfter = new Date(notBefore.getTime() + RELAY_CERT_DAYS * 86_400_000);
      const certificatePem = signCertificate({
        subject: name,
        issuer: issuerName,
        publicKey,
        signingKey: caKey,
        notBefore,
        notAfter,
        ca: false,
        dnsName: name,
        authorityKeyId,
      });
      return { name, certificate: certificatePem, ca: opts.cert, notAfter: notAfter.toISOString() };
    },
  };
}

// --- reading a certificate's name constraints (Node does not expose them) ----

interface Tlv {
  tag: number;
  start: number;
  end: number;
}

function tlv(buf: Buffer, at: number): Tlv {
  const tag = buf[at]!;
  let len = buf[at + 1]!;
  let start = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | buf[start + i]!;
    start += n;
  }
  if (start + len > buf.length) throw new Error('Truncated DER');
  return { tag, start, end: start + len };
}

function children(buf: Buffer, parent: Tlv): Tlv[] {
  const out: Tlv[] = [];
  for (let at = parent.start; at < parent.end;) {
    const t = tlv(buf, at);
    out.push(t);
    at = t.end;
  }
  return out;
}

/** The DNS names a CA certificate's name constraints permit, or null when it has none (it may sign anything). */
export function permittedDomains(certDer: Buffer): string[] | null {
  const cert = tlv(certDer, 0);
  const tbs = children(certDer, cert)[0]!;
  const extensions = children(certDer, tbs).find((t) => t.tag === 0xa3);
  if (!extensions) return null;
  const target = oid(NAME_CONSTRAINTS);
  for (const ext of children(certDer, children(certDer, extensions)[0]!)) {
    const [id, ...rest] = children(certDer, ext);
    if (!id || !certDer.subarray(id.start, id.end).equals(target.subarray(2))) continue;
    const value = rest[rest.length - 1]!;
    const constraints = tlv(certDer, value.start);
    const permitted = children(certDer, constraints).find((t) => t.tag === 0xa0);
    if (!permitted) return [];
    return children(certDer, permitted).flatMap((subtree) => {
      const base = children(certDer, subtree)[0];
      return base?.tag === 0x82 ? [certDer.subarray(base.start, base.end).toString('ascii')] : [];
    });
  }
  return null;
}
