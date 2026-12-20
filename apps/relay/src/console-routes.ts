import { schema } from '@tably/db/sqlite';
import {
  relayConsoleSignInSchema,
  type RelayNetworkDevice,
  type RelayOverview,
  type RelayQueueItem,
} from '@tably/domain';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { consoleCookie, consoleOnly, type RelayAuth } from './auth';
import { parse } from './parse';
import type { PrintService } from './printing';
import type { Store } from './store';

const { outbox, tablets } = schema;

/** A tablet counts as online when it called the Relay in the last 2 minutes (the KDS polls every 5 s). */
export const ONLINE_MS = 2 * 60_000;
const QUEUE_ROWS = 10;

type Payload = {
  order?: { orderNumber?: number };
  shift?: { drawerName?: string };
  device?: { name?: string };
  itemId?: string;
  membershipId?: string;
};

/**
 * What the console overview shows besides the status (design relay-console-overview): the sync queue and the
 * devices on this network. The venue PC only.
 */
export function registerConsoleRoutes(
  app: FastifyInstance,
  { auth, store, printing }: { auth: RelayAuth; store: Store; printing: PrintService },
) {
  app.get('/relay/overview', async (req, reply): Promise<RelayOverview> => {
    await auth.console(req, reply);
    const { snapshot } = auth.venue();
    const columns = {
      seq: outbox.seq,
      kind: outbox.kind,
      payload: outbox.payload,
      status: outbox.status,
      deviceId: outbox.deviceId,
      occurredAt: outbox.occurredAt,
      createdAt: outbox.createdAt,
      size: sql<number>`length(${outbox.payload})`,
    };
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

    const known = [
      ...snapshot.devices.map((d) => ({ id: d.id, name: d.name, kind: d.kind })),
      ...local.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
    ];
    const deviceName = new Map(known.map((d) => [d.id, d.name]));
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

    const queue: RelayQueueItem[] = [...pending, ...sent]
      .filter((r) => r.seq !== null)
      .slice(0, QUEUE_ROWS)
      .map((r) => ({
        seq: r.seq!,
        type: r.kind,
        label: labelOf(r.payload as Payload),
        source: (r.deviceId && deviceName.get(r.deviceId)) || 'Relay',
        sizeBytes: Number(r.size),
        status: r.status === 'sent' ? 'sent' : 'pending',
        occurredAt: (r.occurredAt ?? r.createdAt).toISOString(),
      }));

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
