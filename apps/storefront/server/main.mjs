// The storefront in production (`pnpm start`): React Router's request handler on Express, as `react-router-serve` does,
// but its request log never shows an order status link (phase 7 slice 9): `morgan('tiny')` with the address redacted.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequestHandler } from '@react-router/express';
import compression from 'compression';
import express from 'express';
import morgan from 'morgan';
import { redactStatusLinks } from './redact.mjs';
import { trustedProxies } from './trust-proxy.mjs';

const buildPath = path.resolve(process.argv[2] ?? 'build/server/index.js');
const build = await import(pathToFileURL(buildPath).href);
const client = path.join(path.dirname(buildPath), '..', 'client');
const port = Number(process.env.PORT ?? 3000);

morgan.token('safe-url', (req) => redactStatusLinks(req.originalUrl ?? req.url ?? ''));

const app = express();
app.disable('x-powered-by');
// Behind a proxy that ends HTTPS the page's own address is https:// only when that proxy is believed (forms need it).
app.set('trust proxy', trustedProxies(process.env.TRUST_PROXY));
app.use(compression());
// Files carry the basic headers too; pages get theirs (and their CSP) from `app/entry.server.tsx`.
function fileHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  if (process.env.NODE_ENV === 'production')
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
app.use(
  '/assets',
  express.static(path.join(client, 'assets'), {
    immutable: true,
    maxAge: '1y',
    setHeaders: fileHeaders,
  }),
);
app.use(express.static(client, { maxAge: '1h', setHeaders: fileHeaders }));
app.use(morgan(':method :safe-url :status :res[content-length] - :response-time ms'));
app.all('*', createRequestHandler({ build, mode: process.env.NODE_ENV }));

const server = process.env.HOST
  ? app.listen(port, process.env.HOST, () =>
      console.log(`[storefront] http://${process.env.HOST}:${port}`),
    )
  : app.listen(port, () => console.log(`[storefront] http://localhost:${port}`));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
