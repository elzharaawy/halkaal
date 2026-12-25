import { schema } from '@tably/db/sqlite';
import { eq, sql } from 'drizzle-orm';
import type { RelayDb } from './db';

/** Small key/value state of the Relay (keys, credential, identity), kept in relay_meta. */
export async function getMeta(db: RelayDb, key: string): Promise<string | null> {
  const [row] = await db.select().from(schema.relayMeta).where(eq(schema.relayMeta.key, key));
  return row?.value ?? null;
}

export async function setMeta(db: RelayDb, key: string, value: string): Promise<void> {
  await db
    .insert(schema.relayMeta)
    .values({ key, value })
    .onConflictDoUpdate({
      target: schema.relayMeta.key,
      set: { value, updatedAt: sql`(unixepoch('subsec') * 1000)` },
    });
}

export async function deleteMeta(db: RelayDb, ...keys: string[]): Promise<void> {
  for (const key of keys) await db.delete(schema.relayMeta).where(eq(schema.relayMeta.key, key));
}
