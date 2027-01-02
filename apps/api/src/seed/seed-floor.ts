import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const { diningTables } = schema;

/** A small demo floor plan: a dining room, a bar and a terrace. Skips if the location has tables. */
export async function seedDemoFloor(
  db: Db,
  ids: { orgId: string; businessId: string; locationId: string },
): Promise<boolean> {
  const existing = await db
    .select({ id: diningTables.id })
    .from(diningTables)
    .where(eq(diningTables.locationId, ids.locationId))
    .limit(1);
  if (existing.length > 0) return false;

  const t = (name: string, area: string, seats: number, posX: number, posY: number) => ({
    ...ids,
    orgId: ids.orgId,
    name,
    area,
    seats,
    posX,
    posY,
  });
  await db
    .insert(diningTables)
    .values([
      t('1', 'Dining room', 2, 10, 15),
      t('2', 'Dining room', 2, 30, 15),
      t('3', 'Dining room', 4, 50, 15),
      t('4', 'Dining room', 4, 70, 15),
      t('5', 'Dining room', 6, 15, 55),
      t('6', 'Dining room', 6, 45, 55),
      t('7', 'Dining room', 8, 75, 55),
      t('Bar 1', 'Bar', 2, 15, 30),
      t('Bar 2', 'Bar', 2, 40, 30),
      t('Bar 3', 'Bar', 2, 65, 30),
      t('T1', 'Terrace', 4, 20, 40),
      t('T2', 'Terrace', 4, 50, 40),
      t('T3', 'Terrace', 4, 80, 40),
    ]);
  return true;
}
