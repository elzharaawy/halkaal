import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createRequestHandler } from '@react-router/express';
// @ts-expect-error Express is only used by the plain-JS server, so its types are not installed.
import express from 'express';
import { describe, expect, it } from 'vitest';
import { trustedProxies } from '../../server/trust-proxy.mjs';

/** What a page's server sees as its own address, for a request a proxy on this machine passed on. */
async function seenAddress(trust: string | undefined): Promise<string> {
  const app = express();
  app.set('trust proxy', trustedProxies(trust));
  app.all('*', (req: { protocol: string; ip: string }, res: { send: (text: string) => void }) =>
    res.send(`${req.protocol} ${req.ip}`),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await new Promise((resolve, reject) => {
      http
        .get(
          {
            host: '127.0.0.1',
            port,
            headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9' },
          },
          (res) => {
            let text = '';
            res.on('data', (d) => (text += d));
            res.on('end', () => resolve(text));
          },
        )
        .on('error', reject);
    });
  } finally {
    server.close();
  }
}

describe('TRUST_PROXY in HQ and the storefront', () => {
  it('believes a proxy only when it is named', async () => {
    expect(await seenAddress('127.0.0.0/8')).toBe('https 203.0.113.9');
    expect(await seenAddress(undefined)).toBe('http 127.0.0.1');
    // Somebody who reaches us directly cannot pretend.
    expect(await seenAddress('10.0.0.0/8')).toBe('http 127.0.0.1');
  });

  it('reads the setting like the API', () => {
    expect(trustedProxies('true')).toBe(true);
    expect(trustedProxies('false')).toBe(false);
    expect(trustedProxies('2')).toBe(2);
    expect(trustedProxies('10.0.0.0/8, 172.16.0.1')).toEqual(['10.0.0.0/8', '172.16.0.1']);
  });

  it('is one file in two places, and React Router still answers through Express', () => {
    const file = (app: string) =>
      readFileSync(path.resolve(process.cwd(), `../${app}/server/trust-proxy.mjs`), 'utf8');
    expect(file('storefront')).toBe(file('hq'));
    expect(typeof createRequestHandler).toBe('function');
  });
});
