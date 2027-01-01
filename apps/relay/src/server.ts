import fastifyStatic from '@fastify/static';
import { schema } from '@tably/db/sqlite';
import { count, eq } from 'drizzle-orm';
import { PosError, type RelayCompared } from '@tably/pos-core';
import Fastify, { type FastifyError } from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { accessHeaders, type RelayConfig } from './config';
import { openRelayDb } from './db';
import { clearPairing, CloudClient, CloudError, loadKeys, loadPairing } from './cloud';
import { ApprovalKey, registerSealedApprovals } from './approval-key';
import { consoleOnly, RelayAuth, RelayError, requireDevice } from './auth';
import { HqData } from './hq-data';
import { pruneCommands, registerCommands } from './commands';
import { registerConsoleRoutes } from './console-routes';
import { registerClockRoutes } from './clock-routes';
import { registerCashControlRoutes } from './cash-control';
import { registerDrawerRoutes } from './drawer-routes';
import { HqCloses } from './hq-closes';
import { HqKitchen } from './hq-kitchen';
import { registerFailedPrintRoutes } from './failed-prints';
import { registerKitchenRoutes } from './kitchen-routes';
import { registerKitchenWaiterRoutes } from './kitchen-waiter';
import { LogBook, redact } from './log-book';
import { registerLeaveRoutes } from './leave-routes';
import { registerOnlineRoutes, type OnlineLink } from './online-routes';
import { registerTableRoutes } from './table-routes';
import { registerMoveRoutes } from './move-routes';
import { PhotoStore, registerPhotoRoutes } from './photos';
import { registerPosRoutes } from './pos-routes';
import { PrinterCommands } from './printer-commands';
import { registerPrinterRoutes } from './printer-routes';
import { PrintService } from './printing';
import { registerApprovalAlerts } from './refused-approvals';
import { Store } from './store';
import { takeOver } from './takeover';
import { Comparing } from './compare';
import { RelayTls } from './tls';
import { shippedUpdateKey, UpdateService, type UpdateOptions } from './updates';
import { registerTabletRoutes } from './tablet-routes';
import { lanAddresses, PairingWorker } from './pairing';
import { SyncWorker, type SyncWorkerOptions } from './sync-worker';
import {
  relayComparedSchema,
  type RelayEventAck,
  type RelayNews,
  type RelayUpdate,
} from '@tably/domain';

const APPS = [
  { name: 'terminal', prefix: '/terminal/' },
  { name: 'kds', prefix: '/kds/' },
  { name: 'console', prefix: '/console/' },
] as const;

const distOf = (config: RelayConfig, name: (typeof APPS)[number]['name']) =>
  name === 'terminal'
    ? config.RELAY_TERMINAL_DIST
    : name === 'kds'
      ? config.RELAY_KDS_DIST
      : config.RELAY_CONSOLE_DIST;

export async function buildRelay(
  config: RelayConfig,
  opts: {
    fetch?: typeof fetch;
    startSync?: boolean;
    startPairing?: boolean;
    sync?: Pick<SyncWorkerOptions, 'batchSize' | 'maxBatchesPerTick'>;
    /** Print worker options (tests: faster ticks, a fake clock). */
    printing?: ConstructorParameters<typeof PrintService>[2];
    /** Automatic updates (tests: another key, folder or running version). */
    updates?: Partial<Pick<UpdateOptions, 'dir' | 'publicKey' | 'running' | 'checkMs'>>;
    startUpdates?: boolean;
  } = {},
) {
  const { db, sqlite, close } = await openRelayDb(config.RELAY_DB_PATH);
  // HTTPS on the venue network (plan §12): the LAN port speaks TLS with the certificate for this Relay's name,
  // and the venue PC also gets the console over plain HTTP on 127.0.0.1 (it never leaves the machine).
  const tls = await RelayTls.load(db);
  let consoleServer: http.Server | null = null;
  // What the console's Logs page shows. The service wrapper keeps its log beside the updates folder.
  const logs = new LogBook(
    config.RELAY_UPDATE_DIR
      ? path.join(path.dirname(path.resolve(config.RELAY_UPDATE_DIR)), 'logs', 'relay.log')
      : null,
  );
  const app = Fastify({
    logger:
      config.LOG_LEVEL === 'silent'
        ? false
        : {
            level: config.LOG_LEVEL,
            hooks: {
              streamWrite: (line: string) => {
                logs.add(line);
                return line;
              },
            },
            serializers: {
              // Without the query: a tablet's one-time pairing code travels there (/terminal/?pair=...).
              req: (req: { method?: string; url?: string; ip?: string }) => ({
                method: req.method,
                url: req.url?.split('?')[0],
                remoteAddress: req.ip,
              }),
            },
          },
    ...(config.https
      ? {
          serverFactory: (handler: http.RequestListener) => {
            consoleServer = http.createServer(handler);
            return https.createServer(tls.secureOptions, handler) as unknown as http.Server;
          },
        }
      : {}),
  });
  tls.onChange = (key, cert) => {
    (app.server as unknown as https.Server).setSecureContext({ key, cert });
    app.log.info({ name: tls.cert?.name, notAfter: tls.cert?.notAfter }, 'TLS certificate updated');
  };
  // Live data: one writer, one transaction per change with its events (plan §6).
  const store = new Store(db, sqlite);
  tls.alone = (fn) => store.alone(fn);

  const sync = new SyncWorker({
    db,
    apiUrl: config.RELAY_API_URL,
    intervalMs: config.RELAY_SYNC_INTERVAL_MS,
    log: app.log,
    fetch: opts.fetch,
    headers: accessHeaders(config),
    alone: (fn) => store.alone(fn),
    // HQ shows each Relay's version and update state (declared below; read when a batch is built).
    software: () => updates.software(),
    ...opts.sync,
  });

  // Automatic updates: only under the service wrapper (it sets RELAY_UPDATE_DIR and restarts into the new version)
  // and only with the release key this build shipped with.
  const updateDir =
    opts.updates?.dir ??
    config.RELAY_UPDATE_DIR ??
    path.join(path.dirname(path.resolve(config.RELAY_DB_PATH)), 'updates');
  const updates = new UpdateService({
    dir: updateDir,
    current: pkg.version,
    publicKey:
      opts.updates?.publicKey !== undefined
        ? opts.updates.publicKey
        : config.RELAY_UPDATE_DIR
          ? shippedUpdateKey()
          : null,
    running: opts.updates?.running,
    store,
    sqlite,
    dbPath: path.resolve(config.RELAY_DB_PATH),
    log: app.log,
    checkMs: opts.updates?.checkMs ?? config.RELAY_UPDATE_CHECK_MS,
  });

  // HQ data (menu, staff, tablets) the location runs on, as last downloaded.
  const hq = new HqData(db, (fn) => store.alone(fn));
  await hq.load();

  // A newly paired Relay takes over the drawer (and orders) still open at its location (plan §8.5).
  // Bills the PC kept from before, and what another Relay sent late, are compared with the cloud (plan §8.9).
  const comparing = new Comparing(store, app.log, () =>
    pairing.state.status === 'paired' ? pairing.state.identity : null,
  );
  hq.onTakeover = async (takeover) => {
    const identity = pairing.state.status === 'paired' ? pairing.state.identity : null;
    if (!identity) return;
    const tenant = {
      orgId: identity.orgId,
      businessId: identity.businessId,
      locationId: identity.locationId,
    };
    const taken = await store.write(tenant, (w) => takeOver(w.db, takeover), { command: false });
    if (
      taken.shiftId ||
      taken.orders ||
      taken.timeEntries ||
      taken.printers ||
      taken.skipped.length
    )
      app.log.info(taken, 'took over live data from the cloud');
  };

  // Menu photos, kept here for the tablets.
  const photos = new PhotoStore(store, app.log);

  // Pairing: an unpaired Relay shows a code until an admin enters it in HQ.
  const cloud = new CloudClient(config.RELAY_API_URL, opts.fetch, accessHeaders(config));
  const keys = await loadKeys(db);
  const saved = await loadPairing(db);
  const pairing = new PairingWorker({
    db,
    cloud,
    keys,
    version: pkg.version,
    log: app.log,
    pollMs: config.RELAY_PAIRING_POLL_MS,
    lanAddress: config.RELAY_LAN_ADDRESS,
    onPaired: () => void usePairing(),
  });

  let onlineLink: OnlineLink | null = null;
  // Set below with the routes; the sync check uses it only once the Relay runs.
  let online: ReturnType<typeof registerOnlineRoutes> | null = null;
  let tables: ReturnType<typeof registerTableRoutes> | null = null;

  /**
   * Once paired, each cloud check is a signed pull of the HQ data (down-sync): it proves the credential,
   * lets HQ show the Relay online and brings menu, staff and tablet changes. Revoked in HQ: pair again.
   */
  async function usePairing() {
    const current = await loadPairing(db);
    if (!current) return;
    const signedBy = { keys, credential: current.credential };
    // Online orders (phase 7 slice 7): signed calls to the cloud, which decides.
    onlineLink = {
      call: (method, path, body) => cloud.request(method, path, { body, signedBy }),
    };
    // Up-sync: the outbox goes to the cloud in seq order (plan §6).
    sync.upload = (batch) =>
      cloud.request<RelayEventAck>('POST', '/relay/events', {
        body: batch,
        signedBy,
        timeoutMs: 30_000,
      });
    comparing.cloud = {
      compare: async (asked) =>
        relayComparedSchema.parse(
          await cloud.request('POST', '/relay/compare', {
            body: asked,
            signedBy,
            timeoutMs: 30_000,
          }),
        ) as unknown as RelayCompared,
      news: (since) =>
        cloud.request<RelayNews>(
          'GET',
          `/relay/news${since ? `?since=${encodeURIComponent(since)}` : ''}`,
          { signedBy },
        ),
    };
    sync.compare = (mark) => comparing.run(mark);
    updates.cloud = {
      latest: (current) =>
        cloud.request<RelayUpdate>('GET', `/relay/update?current=${encodeURIComponent(current)}`, {
          signedBy,
        }),
      download: (url) => cloud.download(url, signedBy),
    };
    sync.probe = async () => {
      try {
        if (await hq.pull(cloud, signedBy))
          app.log.info({ version: hq.version }, 'HQ data updated');
        // Accepted online orders whose cloud answer was lost (or the Relay restarted): finish them, once.
        const recovered = await (online?.recover() ?? Promise.resolve(0)).catch((err: unknown) => {
          app.log.warn({ err }, 'could not finish accepted online orders');
          return 0;
        });
        if (recovered) app.log.info({ recovered }, 'finished accepted online orders');
        const onBills = await (tables?.recover() ?? Promise.resolve(0)).catch((err: unknown) => {
          app.log.warn({ err }, 'could not finish accepted orders from tables');
          return 0;
        });
        if (onBills) app.log.info({ recovered: onBills }, 'finished accepted orders from tables');
        if (config.https) await certificate(signedBy);
        // Beside the sync, never before it: a slow picture must not hold up sales.
        void syncPhotos(signedBy);
      } catch (err) {
        if (err instanceof CloudError && err.code === 'RELAY_UNAUTHORIZED') {
          // Its queued changes still go up first (the cloud takes those made before the revocation).
          const { sent } = await sync.drainAndForget();
          app.log.warn({ sent }, 'this Relay was revoked in HQ: showing a new pairing code');
          sync.probe = null;
          sync.upload = null;
          sync.compare = null;
          comparing.cloud = null;
          onlineLink = null;
          updates.cloud = null;
          await clearPairing(db);
          await hq.clear();
          await tls.clear();
          pairing.state = { status: 'waiting', error: 'Revoked in HQ' };
          pairing.start();
          throw new Error('This Relay was revoked in HQ: pair it again', { cause: err });
        }
        throw err;
      }
    };
  }
  let photosRunning = false;
  async function syncPhotos(signedBy: { keys: typeof keys; credential: string }) {
    if (photosRunning) return;
    photosRunning = true;
    await photos.sync(hq.snapshot, cloud, signedBy).finally(() => (photosRunning = false));
  }
  /** Get or renew the TLS certificate; a cloud that cannot issue one leaves the Relay serving what it has. */
  async function certificate(signedBy: { keys: typeof keys; credential: string }) {
    try {
      await tls.ensure(cloud, signedBy);
    } catch (err) {
      app.log.warn({ err }, 'could not get a TLS certificate from the cloud');
    }
  }
  if (saved) {
    pairing.state = { status: 'paired', identity: saved.identity };
    await usePairing();
  }

  // The terminal and kitchen screen API on the LAN (plan §4), answering like the cloud API.
  const auth = new RelayAuth(store, hq, () =>
    pairing.state.status === 'paired' ? pairing.state.identity : null,
  );
  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (error instanceof RelayError || error instanceof PosError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      });
    }
    if (error.statusCode && error.statusCode < 500)
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code ?? 'BAD_REQUEST', message: error.message } });
    req.log.error({ err: error }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  });
  // Every tablet request carries its device token (§12), checked before anything else, replays included.
  requireDevice(app, auth);
  // Command ids: a tablet's repeat of a change gets the first answer back (commands.ts).
  registerCommands(app, store);
  await pruneCommands(store);
  const approvalKey = await store.alone(() => ApprovalKey.load(db));
  registerSealedApprovals(app, approvalKey, store);
  // Printing to network printers on the LAN (kitchen tickets, receipts, test pages); works offline.
  const printing = new PrintService(store, app.log, opts.printing);
  // Printers added, changed and tried out from HQ.
  sync.printers = new PrinterCommands(store, printing, app.log, () =>
    pairing.state.status === 'paired' && hq.snapshot ? auth.venue() : null,
  );
  // The drawer closed from HQ.
  sync.closes = new HqCloses(store, app.log, () =>
    pairing.state.status === 'paired' ? pairing.state.identity : null,
  );
  // Taps in HQ's kitchen pages.
  sync.kitchen = new HqKitchen(store, app.log, () =>
    pairing.state.status === 'paired' ? pairing.state.identity : null,
  );
  registerPosRoutes(app, { auth, store, printing, approvalKey: approvalKey.publicKey });
  registerCashControlRoutes(app, { auth, store });
  registerMoveRoutes(app, { auth, store });
  online = registerOnlineRoutes(app, { auth, store, printing, link: () => onlineLink });
  tables = registerTableRoutes(app, { auth, store, printing, link: () => onlineLink });
  // Guest data of online orders is cleared after 90 days (plan §12), online or not: at start, then every hour.
  const forgetGuests = () =>
    online?.forgetGuests().catch((err: unknown) => {
      app.log.warn({ err }, 'could not clear old guest data');
      return 0;
    });
  void tables.forget();
  void forgetGuests();
  const forgetTimer = setInterval(() => {
    void forgetGuests();
    void tables?.forget();
  }, 60 * 60_000);
  forgetTimer.unref();
  app.addHook('onClose', async () => clearInterval(forgetTimer));
  registerKitchenRoutes(app, { auth, store });
  registerKitchenWaiterRoutes(app, { auth, store, printing });
  registerFailedPrintRoutes(app, { auth, store, printing });
  registerDrawerRoutes(app, { auth, store });
  registerApprovalAlerts(app, { auth, store });
  registerClockRoutes(app, { auth, store });
  registerLeaveRoutes(app, { auth, link: () => onlineLink });
  registerConsoleRoutes(app, {
    auth,
    store,
    printing,
    updates,
    logs,
    dbPath: path.resolve(config.RELAY_DB_PATH),
  });
  registerPrinterRoutes(app, { auth, store, printing });
  registerPhotoRoutes(app, photos);
  registerTabletRoutes(app, {
    auth,
    store,
    appUrl: (kind) => `${baseUrl()}/${kind}/`,
  });

  /** Where tablets reach this Relay: its certificate's hostname over HTTPS, the bare address in development. */
  function baseUrl(): string {
    const [address] = lanAddresses(config.RELAY_LAN_ADDRESS);
    const host = (address && tls.hostname(address)) ?? address ?? 'localhost';
    return `${config.https ? 'https' : 'http'}://${host}:${config.RELAY_PORT}`;
  }

  // What the Relay console shows (pairing code, then the location it serves).
  app.get('/relay/status', async (req) => {
    // The pairing code is on it: the venue PC only.
    consoleOnly(req);
    return {
      service: 'tably-relay',
      version: pkg.version,
      uptimeSeconds: Math.round(process.uptime()),
      port: config.RELAY_PORT,
      lanAddresses: lanAddresses(config.RELAY_LAN_ADDRESS),
      baseUrl: baseUrl(),
      https: {
        on: config.https,
        name: tls.cert?.name ?? null,
        notAfter: tls.cert?.notAfter ?? null,
      },
      pairing: pairing.state,
      console: await auth.consoleSession(req),
      hqData: hq.summary(),
      sync: {
        ...sync.status,
        lastError: sync.status.lastError && redact(sync.status.lastError),
      },
    };
  });

  // "Retry sync now" on the console (the venue PC only, like the tablet codes).
  app.post('/relay/sync', async (req, reply) => {
    await auth.console(req, reply);
    return sync.now();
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
      update: updates.status,
    };
  });

  // Serve the terminal and KDS builds on the LAN, with SPA fallback to index.html.
  const served: string[] = [];
  for (const [i, spa] of APPS.entries()) {
    const root = distOf(config, spa.name);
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
      const root = distOf(config, spa.name);
      return reply.type('text/html').send(readFileSync(path.join(root, 'index.html')));
    }
    return reply
      .code(404)
      .send({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` } });
  });
  // The venue PC opens the Relay console; tablets open /terminal/ and kitchen screens /kds/.
  app.get('/', async (_req, reply) => reply.redirect('/console/'));

  app.addHook('onReady', async () => {
    if (opts.startSync !== false) sync.start();
    printing.start();
    if (opts.startUpdates !== false) updates.start();
    if (opts.startPairing !== false && pairing.state.status !== 'paired') pairing.start();
  });
  app.addHook('onClose', async () => {
    const local = consoleServer as http.Server | null;
    if (local?.listening) await new Promise((resolve) => local.close(resolve));
    sync.stop();
    pairing.stop();
    printing.stop();
    updates.stop();
    await printing.idle();
    close();
  });

  return {
    app,
    db,
    sqlite,
    sync,
    pairing,
    keys,
    hq,
    store,
    auth,
    tls,
    printing,
    photos,
    updates,
    logs,
    /** Online orders taken on this Relay (slice 7): `recover()`, `forgetGuests()`. */
    online: online!,
    /** With HTTPS on: the plain-HTTP server for the console on 127.0.0.1 (main.ts listens on it). */
    consoleServer: consoleServer as http.Server | null,
  };
}
