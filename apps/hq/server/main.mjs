// HQ in production (`pnpm start`): React Router's request handler on Express, as `react-router-serve` does, but it can be
// told which proxies to believe (TRUST_PROXY). Behind one that ends HTTPS, HQ otherwise takes its own address for
// http://, and React Router refuses every form as coming from another site.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequestHandler } from '@react-router/express';
import compression from 'compression';
import express from 'express';
import morgan from 'morgan';
import { trustedProxies } from './trust-proxy.mjs';

const buildPath = path.resolve(process.argv[2] ?? 'build/server/index.js');
const build = await import(pathToFileURL(buildPath).href);
const client = path.join(path.dirname(buildPath), '..', 'client');
const port = Number(process.env.PORT ?? 3000);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', trustedProxies(process.env.TRUST_PROXY));
app.use(compression());
app.use('/assets', express.static(path.join(client, 'assets'), { immutable: true, maxAge: '1y' }));
app.use(express.static(client, { maxAge: '1h' }));
app.use(morgan('tiny'));
app.all('*', createRequestHandler({ build, mode: process.env.NODE_ENV }));

const server = process.env.HOST
  ? app.listen(port, process.env.HOST, () => console.log(`[hq] http://${process.env.HOST}:${port}`))
  : app.listen(port, () => console.log(`[hq] http://localhost:${port}`));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
