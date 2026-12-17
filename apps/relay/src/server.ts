import fastifyStatic from '@fastify/static';
import { schema } from '@tably/db/sqlite';
import { count, eq } from 'drizzle-orm';
import Fastify from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import type { RelayConfig } from './config';
import { openRelayDb } from './db';
import { SyncWorker } from './sync-worker';

const APPS = [
  { name: 'terminal', prefix: '/terminal/' },
  { name: 'kds', prefix: '/kds/' },
] as const;

export async function buildRelay(
  config: RelayConfig,
  opts: { fetch?: typeof fetch; startSync?: boolean } = {},
) {
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
  });
  const { db, sqlite, close } = await openRelayDb(config.RELAY_DB_PATH);
  const sync = new SyncWorker({
    db,
    apiUrl: config.RELAY_API_URL,
    intervalMs: config.RELAY_SYNC_INTERVAL_MS,
    log: app.log,
    fetch: opts.fetch,
  });

  app.get('/health', async () => {
    let sqliteStatus: 'ok' | 'down' = 'ok';
    let pending = 0;
    try {
      const [row] = await db
        .select({ n: count() })
        .from(schema.outbox)
        .where(eq(schema.outbox.status, 'pending'));
      pending = row?.n ?? 0;
    } catch {
      sqliteStatus = 'down';
    }
    // The relay's job is to keep the floor running, so a cloud outage is "degraded", not "down".
    const status =
      sqliteStatus === 'down' ? 'down' : sync.status.cloud === 'ok' ? 'ok' : 'degraded';
    return {
      status,
      service: 'tably-relay',
      version: pkg.version,
      uptimeSeconds: Math.round(process.uptime()),
      checks: {
        sqlite: { status: sqliteStatus },
        cloud: {
          status: sync.status.cloud === 'ok' ? 'ok' : 'down',
          ...(sync.status.lastError ? { error: sync.status.lastError } : {}),
        },
      },
      outbox: { pending },
      sync: sync.status,
    };
  });

  // Serve the terminal and KDS builds on the LAN, with SPA fallback to index.html.
  const served: string[] = [];
  for (const [i, spa] of APPS.entries()) {
    const root = spa.name === 'terminal' ? config.RELAY_TERMINAL_DIST : config.RELAY_KDS_DIST;
    if (!existsSync(path.join(root, 'index.html'))) {
      app.log.warn(
        { root },
        `${spa.name} build not found: run \`pnpm --filter @tably/${spa.name} build\` to serve it`,
      );
      continue;
    }
    await app.register(fastifyStatic, {
      root,
      prefix: spa.prefix,
      decorateReply: i === 0,
      wildcard: true,
    });
    served.push(spa.prefix);
  }
  app.setNotFoundHandler((req, reply) => {
    const spa = APPS.find((a) => req.url.startsWith(a.prefix) && served.includes(a.prefix));
    if (spa && req.method === 'GET') {
      const root = spa.name === 'terminal' ? config.RELAY_TERMINAL_DIST : config.RELAY_KDS_DIST;
      return reply.type('text/html').send(readFileSync(path.join(root, 'index.html')));
    }
    return reply
      .code(404)
      .send({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` } });
  });
  app.get('/', async (_req, reply) => reply.redirect('/terminal/'));

  app.addHook('onReady', async () => {
    if (opts.startSync !== false) sync.start();
  });
  app.addHook('onClose', async () => {
    sync.stop();
    close();
  });

  return { app, db, sqlite, sync };
}
