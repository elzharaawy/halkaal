import { schema } from '@tably/db/sqlite';
import { type RelayNetworkDevice, type RelayOverview, type RelayQueueItem } from '@tably/domain';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { RelayAuth } from './auth';
import type { Store } from './store';
import { consoleOnly } from './tablet-routes';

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
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  app.get('/relay/overview', async (req): Promise<RelayOverview> => {
    consoleOnly(req);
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
    const { pending, sent, local } = await store.read(async (db) => ({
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
    return { queue, devices };
  });
}
