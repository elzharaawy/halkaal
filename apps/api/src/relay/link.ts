import { schema } from '@tably/db/pg';
import { RELAY_OFFLINE_AFTER_MS, type VenueLink } from '@tably/domain';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db';

const { devices } = schema;

/** Whether a change made in HQ reaches the location's tablets at once, through its Relay, or once the Relay is back. */
export const venueLink = async (tx: Tx, locationId: string): Promise<VenueLink> =>
  (await venueRelay(tx, locationId)).link;

/** The same, and when the Relay was last heard (null without one, or never). */
export async function venueRelay(
  tx: Tx,
  locationId: string,
): Promise<{ link: VenueLink; seenAt: Date | null }> {
  const [relay] = await tx
    .select({ seen: devices.lastSeenAt })
    .from(devices)
    .where(
      and(eq(devices.locationId, locationId), eq(devices.kind, 'relay'), isNull(devices.revokedAt)),
    )
    .limit(1);
  if (!relay) return { link: 'cloud', seenAt: null };
  const { seen } = relay;
  const here = seen && Date.now() - seen.getTime() <= RELAY_OFFLINE_AFTER_MS;
  return { link: here ? 'relay' : 'relay_offline', seenAt: seen };
}
