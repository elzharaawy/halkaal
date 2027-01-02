import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  X509Certificate,
} from 'node:crypto';
import https from 'node:https';
import { type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  caIssuer,
  createRelayCa,
  permittedDomains,
  RELAY_CERT_DAYS,
  relayLabel,
  signCertificate,
} from '../src/relay/certificates';

const DEVICE = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const DOMAIN = 'venue.tably.test';

function relayKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    publicPem: publicKey.export({ format: 'pem', type: 'spki' }) as string,
    privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
  };
}

describe('Relay certificates', () => {
  it('makes a CA and issues a wildcard server certificate for the Relay public key', () => {
    const ca = createRelayCa({ domain: DOMAIN });
    const caCert = new X509Certificate(ca.cert);
    expect(caCert.ca).toBe(true);
    expect(caCert.verify(caCert.publicKey)).toBe(true);

    const key = relayKey();
    const issued = caIssuer({ ...ca, domain: DOMAIN }).issue(DEVICE, key.publicPem);
    expect(issued.name).toBe(`*.${relayLabel(DEVICE)}.${DOMAIN}`);
    expect(relayLabel(DEVICE)).toBe('r0190a1b2c3d47e5f8a9b0c1d2e3f4a5b');

    const cert = new X509Certificate(issued.certificate);
    expect(cert.ca).toBe(false);
    expect(cert.verify(caCert.publicKey)).toBe(true);
    expect(cert.checkIssued(caCert)).toBe(true);
    expect(cert.subjectAltName).toBe(`DNS:${issued.name}`);
    expect(cert.checkHost(`192-168-1-20.${relayLabel(DEVICE)}.${DOMAIN}`)).toBeTruthy();
    expect(cert.checkHost(`192-168-1-20.rother.${DOMAIN}`)).toBeUndefined();
    expect(cert.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
    const days = (Date.parse(cert.validTo) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(RELAY_CERT_DAYS);
    expect(cert.publicKey.export({ format: 'pem', type: 'spki' })).toBe(key.publicPem);
  });

  it('refuses keys that are not P-256 and a key that does not match the CA', () => {
    const ca = createRelayCa({ domain: DOMAIN });
    const issuer = caIssuer({ ...ca, domain: DOMAIN });
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() =>
      issuer.issue(DEVICE, rsa.publicKey.export({ format: 'pem', type: 'spki' }) as string),
    ).toThrow(/P-256/);
    expect(() =>
      caIssuer({ cert: ca.cert, key: createRelayCa({ domain: DOMAIN }).key, domain: DOMAIN }),
    ).toThrow(/does not match/);
  });

  it('serves TLS that a client trusting the CA accepts for the Relay hostname only', async () => {
    const ca = createRelayCa({ domain: DOMAIN });
    const key = relayKey();
    const issued = caIssuer({ ...ca, domain: DOMAIN }).issue(DEVICE, key.publicPem);
    const server = https.createServer({ key: key.privatePem, cert: issued.certificate }, (_, res) =>
      res.end('ok'),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const get = (servername: string) =>
      new Promise<string>((resolve, reject) => {
        https
          .get({ host: '127.0.0.1', port, servername, ca: ca.cert, path: '/' }, (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c.toString()));
            res.on('end', () => resolve(body));
          })
          .on('error', reject);
      });
    try {
      expect(await get(`10-0-0-5.${relayLabel(DEVICE)}.${DOMAIN}`)).toBe('ok');
      await expect(get(`10-0-0-5.relsewhere.${DOMAIN}`)).rejects.toThrow(/altnames|Hostname/);
    } finally {
      server.close();
    }
  });

  describe('name constraints (the CA signs Relay names only)', () => {
    /** Serve `cert` over TLS on 127.0.0.1 and connect as `servername`, trusting only `caPem`. */
    async function handshake(opts: {
      key: string;
      cert: string;
      caPem: string;
      servername: string;
    }) {
      const server = https.createServer({ key: opts.key, cert: opts.cert }, (_, res) =>
        res.end('ok'),
      );
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as AddressInfo).port;
      try {
        return await new Promise<string>((resolve, reject) => {
          https
            .get(
              { host: '127.0.0.1', port, servername: opts.servername, ca: opts.caPem, path: '/' },
              (res) => {
                let body = '';
                res.on('data', (c: Buffer) => (body += c.toString()));
                res.on('end', () => resolve(body));
              },
            )
            .on('error', reject);
        });
      } finally {
        server.close();
      }
    }

    /** A leaf the issuer would never make, signed with the CA's own key: the CA key leaked, say. */
    function forged(ca: { cert: string; key: string }, dnsName: string) {
      const leaf = relayKey();
      const now = Date.now();
      const cert = signCertificate({
        subject: dnsName,
        issuer: new X509Certificate(ca.cert).subject.replace(/^CN=/, ''),
        publicKey: createPublicKey(leaf.publicPem),
        signingKey: createPrivateKey(ca.key),
        notBefore: new Date(now - 60_000),
        notAfter: new Date(now + 86_400_000),
        ca: false,
        dnsName,
      });
      return { key: leaf.privatePem, cert };
    }

    it('makes a CA that permits only the Relay domain', () => {
      const ca = createRelayCa({ domain: DOMAIN });
      expect(permittedDomains(new X509Certificate(ca.cert).raw)).toEqual([DOMAIN]);
      expect(() => createRelayCa({ domain: 'not a domain' })).toThrow(/Not a DNS domain/);
    });

    it('refuses to sign any other name: a certificate for another site, even signed with the CA key, is refused', async () => {
      const ca = createRelayCa({ domain: DOMAIN });
      for (const name of ['shop.example.com', 'venue.tably.test.evil.com', 'tably.test']) {
        const leaf = forged(ca, name);
        await expect(handshake({ ...leaf, caPem: ca.cert, servername: name })).rejects.toThrow(
          /subtree/i,
        );
      }
      // The same forgery inside the domain is accepted: the constraint, not the forgery, is what refused them.
      const inside = `anything.${DOMAIN}`;
      expect(await handshake({ ...forged(ca, inside), caPem: ca.cert, servername: inside })).toBe(
        'ok',
      );
    });

    it('will not issue from a CA that is not limited to RELAY_DOMAIN', () => {
      // A CA for another domain.
      const other = createRelayCa({ domain: 'example.com' });
      expect(() => caIssuer({ ...other, domain: DOMAIN })).toThrow(/limited to RELAY_DOMAIN/);
      // A CA with no constraint at all (as made before name constraints).
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const open = signCertificate({
        subject: 'Old CA',
        issuer: 'Old CA',
        publicKey,
        signingKey: privateKey,
        notBefore: new Date(Date.now() - 60_000),
        notAfter: new Date(Date.now() + 86_400_000),
        ca: true,
      });
      expect(permittedDomains(new X509Certificate(open).raw)).toBeNull();
      const key = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
      expect(() => caIssuer({ cert: open, key, domain: DOMAIN })).toThrow(/every name/);
    });
  });
});
