import { schema } from '@tably/db/pg';
import { relaySyncState } from '@tably/domain';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db';

const { devices, locations, relayStreams, syncQuarantine } = schema;

export interface RelayBehind {
  locationId: string;
  name: string;
  lastSeenAt: string | null;
  queue: number;
  held: number;
}

/** The active Relays of a business (or one location) that are away, or have events queued or set aside: what they did may be missing. */
export async function relaysBehind(
  tx: Tx,
  businessId: string,
  locationId?: string,
): Promise<RelayBehind[]> {
  const rows = await tx
    .select({ device: devices, name: locations.name, queue: relayStreams.queuePending })
    .from(devices)
    .innerJoin(locations, eq(locations.id, devices.locationId))
    .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
    .where(
      and(
        eq(locations.businessId, businessId),
        locationId ? eq(locations.id, locationId) : undefined,
        eq(devices.kind, 'relay'),
        isNull(devices.revokedAt),
      ),
    )
    .orderBy(asc(locations.name));
  const open = await tx
    .select({ deviceId: syncQuarantine.deviceId })
    .from(syncQuarantine)
    .where(eq(syncQuarantine.status, 'open'));
  return rows
    .map(({ device, name, queue }) => ({
      locationId: device.locationId!,
      name,
      lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
      queue: queue ?? 0,
      held: open.filter((h) => h.deviceId === device.id).length,
    }))
    .filter(
      (r) =>
        relaySyncState(
          { lastSeenAt: r.lastSeenAt, queuePending: r.queue, held: r.held },
          Date.now(),
        ) !== 'synced',
    );
}
