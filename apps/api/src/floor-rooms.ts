import { schema } from '@tably/db/pg';
import type { FloorRoom } from '@tably/domain';
import { and, asc, eq, notInArray } from 'drizzle-orm';
import type { Tx } from './db';

const { diningTables, floorRooms } = schema;

/** The areas of a location that were given a look; the others are plain. */
export const loadRooms = (tx: Tx, locationId: string): Promise<FloorRoom[]> =>
  tx
    .select({
      area: floorRooms.area,
      background: floorRooms.background,
      description: floorRooms.description,
    })
    .from(floorRooms)
    .where(eq(floorRooms.locationId, locationId))
    .orderBy(asc(floorRooms.area));

/** An area is there as long as it has a table. One that is gone takes its look along, also for a later one of that name. */
export async function dropEmptyRooms(tx: Tx, locationId: string): Promise<void> {
  const inUse = tx
    .select({ area: diningTables.area })
    .from(diningTables)
    .where(and(eq(diningTables.locationId, locationId), eq(diningTables.isActive, true)));
  await tx
    .delete(floorRooms)
    .where(and(eq(floorRooms.locationId, locationId), notInArray(floorRooms.area, inUse)));
}
