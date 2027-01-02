import { schema } from '@tably/db/pg';
import { isNull, lte, or, sql } from 'drizzle-orm';
import type { Tx } from './db';

const { itemLocationOverrides } = schema;

/**
 * Mark an item sold out at a location, or back on sale; its price there is left alone. The latest decision wins,
 * whoever made it (HQ, a kitchen screen, a Relay). A Relay's change syncs late, so it comes with `happenedAt`: one
 * older than what is recorded changes nothing. Without it the change is made now, and always wins.
 */
export async function setAvailability(
  tx: Tx,
  at: { orgId: string; businessId: string; locationId: string; itemId: string },
  isAvailable: boolean,
  happenedAt?: Date,
): Promise<void> {
  const when = happenedAt ?? new Date();
  const { availabilityAt } = itemLocationOverrides;
  await tx
    .insert(itemLocationOverrides)
    .values({ ...at, isAvailable, availabilityAt: when })
    .onConflictDoUpdate({
      target: [itemLocationOverrides.itemId, itemLocationOverrides.locationId],
      set: {
        isAvailable,
        // Never backwards, whatever a Relay's clock said before.
        availabilityAt: sql`greatest(${availabilityAt}, excluded.availability_at)`,
        updatedAt: sql`now()`,
      },
      setWhere: happenedAt ? or(isNull(availabilityAt), lte(availabilityAt, when)) : undefined,
    });
}
