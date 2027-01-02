import { schema } from '@tably/db/sqlite';
import {
  relayConsoleSignInSchema,
  relaySyncLogQuerySchema,
  type RelayLogEntry,
  type RelayNetworkDevice,
  type RelayOverview,
  type RelayQueueItem,
  type RelaySoftwareView,
  type RelaySyncLog,
} from '@tably/domain';
import { and, asc, count, desc, eq, gt, isNotNull, lt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { statSync } from 'node:fs';
import { consoleCookie, consoleOnly, type RelayAuth } from './auth';
import { redact, type LogBook } from './log-book';
import { parse } from './parse';
import type { PrintService } from './printing';
import type { Store } from './store';
import type { UpdateService } from './updates';

const { outbox, tablets } = schema;

/** A tablet counts as online when it called the Relay in the last 2 minutes (the KDS polls every 5 s). */
export const ONLINE_MS = 2 * 60_000;
const QUEUE_ROWS = 10;
const SYNC_ROWS = 50;
const LOG_ROWS = 500;

type Payload = {
  order?: { orderNumber?: number };
  shift?: { drawerName?: string };
  device?: { name?: string };
  itemId?: string;
  membershipId?: string;
};

const columns = {
  seq: outbox.seq,
  kind: outbox.kind,
  payload: outbox.payload,
  status: outbox.status,
  deviceId: outbox.deviceId,
  occurredAt: outbox.occurredAt,
  createdAt: outbox.createdAt,
  sentAt: outbox.sentAt,
  size: sql<number>`length(${outbox.payload})`,
};
interface OutboxRow {
  seq: number | null;
  kind: string;
  payload: unknown;
  status: string;
  deviceId: string | null;
  occurredAt: Date | null;
  createdAt: Date;
  sentAt: Date | null;
  size: number;
}

/**
 * What the console's pages show besides the status (design relay-console-overview): the sync queue, the devices on this
 * network, the software and the log. The venue PC only, a signed-in manager once paired, and never the internet.
 */
export function registerConsoleRoutes(
  app: FastifyInstance,
  {
    auth,
    store,
    printing,
    updates,
    logs,
    dbPath,
  }: {
    auth: RelayAuth;
    store: Store;
    printing: PrintService;
    updates: UpdateService;
    logs: LogBook;
    dbPath: string;
  },
) {
  /** An outbox row as the console names it: what it is about and where it came from, not what is in it. */
  function queueItem(tabletName: ReadonlyMap<string, string>): (r: OutboxRow) => RelayQueueItem {
    const { snapshot } = auth.venue();
    const itemName = new Map(
      snapshot.menu.categories.flatMap((c) => c.items.map((i) => [i.id, i.name] as const)),
    );
    const staffName = new Map(snapshot.staff.map((m) => [m.membershipId, m.displayName]));
    const labelOf = (p: Payload): string =>
      p.order?.orderNumber !== undefined
        ? `#${p.order.orderNumber}`
        : (p.shift?.drawerName ??
          p.device?.name ??
          (p.itemId ? itemName.get(p.itemId) : undefined) ??
          (p.membershipId ? staffName.get(p.membershipId) : undefined) ??
          '');
    return (r) => ({
      seq: r.seq!,
      type: r.kind,
      label: labelOf(r.payload as Payload),
      source: (r.deviceId && tabletName.get(r.deviceId)) || 'Relay',
      sizeBytes: Number(r.size),
      status: r.status === 'sent' ? 'sent' : 'pending',
      occurredAt: (r.occurredAt ?? r.createdAt).toISOString(),
    });
  }

  app.get('/relay/overview', async (req, reply): Promise<RelayOverview> => {
    await auth.console(req, reply);
    const { snapshot } = auth.venue();
    const { pending, sent, local, printers } = await store.read(async (db) => ({
      pending: await db
        .select(columns)
        .from(outbox)
        .where(eq(outbox.status, 'pending'))
        .orderBy(asc(outbox.seq))
        .limit(QUEUE_ROWS),
      sent: await db
        .select(columns)
        .from(outbox)
        .where(eq(outbox.status, 'sent'))
        .orderBy(desc(outbox.seq))
        .limit(QUEUE_ROWS),
      local: await db.select().from(tablets).orderBy(asc(tablets.pairedAt)),
      printers: await printing.views(db),
    }));

    // What a revoked tablet did still carries its name; it is no device of this network any more.
    const named = new Map([...snapshot.devices, ...local].map((d) => [d.id, d.name]));
    const known = [...snapshot.devices, ...local.filter((t) => !auth.isRevoked(t.tokenHash))].map(
      (d) => ({ id: d.id, name: d.name, kind: d.kind }),
    );
    const queue = [...pending, ...sent]
      .filter((r) => r.seq !== null)
      .slice(0, QUEUE_ROWS)
      .map(queueItem(named));

    const now = Date.now();
    const seen = auth.presence();
    const devices: RelayNetworkDevice[] = known.map((d) => {
      const s = seen.get(d.id);
      const online = !!s && now - s.at < ONLINE_MS;
      return {
        ...d,
        staffName: online && d.kind === 'terminal' ? (s?.staffName ?? null) : null,
        lastSeenAt: s ? new Date(s.at).toISOString() : null,
        online,
      };
    });
    return { queue, devices, printers };
  });

  app.get('/relay/sync-log', async (req, reply): Promise<RelaySyncLog> => {
    await auth.console(req, reply);
    const { show, after } = parse(relaySyncLogQuerySchema, req.query);
    const { snapshot } = auth.venue();
    const { rows, sent, local } = await store.read(async (db) => {
      const rows = await db
        .select(columns)
        .from(outbox)
        .where(
          and(
            eq(outbox.status, show),
            isNotNull(outbox.seq),
            after === undefined
              ? undefined
              : show === 'pending'
                ? gt(outbox.seq, after)
                : lt(outbox.seq, after),
          ),
        )
        .orderBy(show === 'pending' ? asc(outbox.seq) : desc(outbox.seq))
        .limit(SYNC_ROWS + 1);
      const [n] = await db.select({ n: count() }).from(outbox).where(eq(outbox.status, 'sent'));
      const local = await db.select({ id: tablets.id, name: tablets.name }).from(tablets);
      return { rows, sent: n?.n ?? 0, local };
    });
    const item = queueItem(new Map([...snapshot.devices, ...local].map((d) => [d.id, d.name])));
    return {
      rows: rows
        .slice(0, SYNC_ROWS)
        .map((r) => ({ ...item(r), sentAt: r.sentAt?.toISOString() ?? null })),
      more: rows.length > SYNC_ROWS,
      sent,
    };
  });

  const software = (): RelaySoftwareView => {
    const now = updates.software();
    let databaseBytes: number | null = null;
    try {
      // Recent changes are in the write-ahead file until SQLite moves them over.
      const wal = statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
      databaseBytes = statSync(dbPath).size + (wal?.size ?? 0);
    } catch {
      // an in-memory database (tests)
    }
    return {
      ...now,
      error: now.error && redact(now.error),
      previous: updates.previous(),
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      node: process.versions.node,
      databaseBytes,
    };
  };
  app.get('/relay/software', async (req, reply) => {
    await auth.console(req, reply);
    return software();
  });
  /** Only asks (and downloads): it installs by itself, once the drawer is closed and everything is sent. */
  app.post('/relay/software/check', async (req, reply) => {
    await auth.console(req, reply);
    await updates.checkNow();
    return software();
  });

  app.get('/relay/logs', async (req, reply): Promise<{ entries: RelayLogEntry[] }> => {
    await auth.console(req, reply);
    return { entries: logs.latest(LOG_ROWS) };
  });

  // Sign-in (plan §12): the managers of the HQ copy, then one of them with their PIN.
  app.get('/relay/console/managers', async (req) => {
    consoleOnly(req);
    return { managers: auth.consoleManagers() };
  });

  app.post('/relay/console/sign-in', async (req, reply) => {
    consoleOnly(req);
    const b = parse(relayConsoleSignInSchema, req.body);
    const { token, name } = await auth.consoleSignIn(b.membershipId, b.pin);
    reply.header('set-cookie', consoleCookie(req, token));
    return { membershipId: b.membershipId, name };
  });

  app.post('/relay/console/sign-out', async (req, reply) => {
    consoleOnly(req);
    reply.header('set-cookie', consoleCookie(req, null));
    return { ok: true };
  });
}
