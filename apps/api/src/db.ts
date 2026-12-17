import { schema } from '@tably/db/pg';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(connectionString: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 3_000 });
  // An idle client erroring (e.g. Postgres restarting) must not crash the process.
  pool.on('error', () => {});
  return { db: drizzle(pool, { schema }), pool };
}

/**
 * Run `fn` in a transaction scoped to one organisation. Row-level security policies compare
 * org_id with the transaction-local `app.org_id` setting, so every query inside `fn` can only see
 * and write that organisation's rows. All tenant data access must go through this.
 */
export async function withTenant<T>(db: Db, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
