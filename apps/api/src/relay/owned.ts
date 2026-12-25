import { schema } from '@tably/db/pg';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError } from '../errors';

const { devices } = schema;

/**
 * One writer per location (Relay plan §2, decision 1): when a location has an active Relay, its live data
 * (orders, payments, refunds, drawer shifts, kitchen tickets, 86s) changes only on the Relay and reaches the
 * cloud as events. A change sent straight to the cloud is refused with 409 RELAY_OWNED; reads keep working.
 */
export async function assertNotRelayOwned(tx: Tx, locationId: string): Promise<void> {
  const [relay] = await tx
    .select({ id: devices.id, name: devices.name })
    .from(devices)
    .where(
      and(eq(devices.locationId, locationId), eq(devices.kind, 'relay'), isNull(devices.revokedAt)),
    )
    .limit(1);
  if (relay)
    throw new AppError(
      409,
      'RELAY_OWNED',
      `This location runs on its Relay (${relay.name}): make the change on a tablet connected to the Relay`,
      { relayId: relay.id },
    );
}
