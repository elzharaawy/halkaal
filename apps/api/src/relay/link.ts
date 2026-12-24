import { schema } from '@tably/db/pg';
import { RELAY_OFFLINE_AFTER_MS, type VenueLink } from '@tably/domain';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db';

const { devices } = schema;

/** Whether a change made in HQ reaches the location's tablets at once, through its Relay, or once the Relay is back. */
export async function venueLink(tx: Tx, locationId: string): Promise<VenueLink> {
  const [relay] = await tx
    .select({ seen: devices.lastSeenAt })
    .from(devices)
    .where(
      and(eq(devices.locationId, locationId), eq(devices.kind, 'relay'), isNull(devices.revokedAt)),
    )
    .limit(1);
  if (!relay) return 'cloud';
  return relay.seen && Date.now() - relay.seen.getTime() <= RELAY_OFFLINE_AFTER_MS
    ? 'relay'
    : 'relay_offline';
}
