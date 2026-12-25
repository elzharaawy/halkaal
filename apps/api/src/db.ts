import { schema } from '@tably/db/pg';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export class ParallelQueryError extends Error {
  constructor() {
    super(
      'A query started while another was still running on the same database client. ' +
        'A transaction is one connection: await its queries one after another (no Promise.all on tx).',
    );
    this.name = 'ParallelQueryError';
  }
}

const guarded = Symbol('tably.serialQueries');

/**
 * Make overlapping queries on one client fail with ParallelQueryError. pg only queues them
 * (deprecated, removed in pg@9); inside a transaction they usually mean `Promise.all` on `tx`.
 * The guard still runs them one after another, so the connection and its transaction stay usable
 * (the rollback works), then rejects the query that overlapped. Applied outside production so tests
 * and development catch it.
 */
export function guardSerialQueries(client: pg.ClientBase): void {
  const c = client as pg.ClientBase & { [guarded]?: true };
  if (c[guarded]) return;
  c[guarded] = true;
  const query = client.query.bind(client) as (...args: unknown[]) => unknown;
  let tail: Promise<unknown> = Promise.resolve();
  let inFlight = 0;
  let reported = false;
  (client as { query: unknown }).query = (...args: unknown[]) => {
    // Callback style is pg.Pool#query, one query per checkout: nothing to guard.
    if (typeof args.at(-1) === 'function') return query(...args);
    const parallel = inFlight > 0 && !reported;
    // Report once per burst, so the transaction's own ROLLBACK still goes through.
    if (parallel) reported = true;
    inFlight++;
    const run = tail.then(() => query(...args));
    tail = run.catch(() => undefined);
    return run
      .then(
        (result) => {
          if (parallel) throw new ParallelQueryError();
          return result;
        },
        (error: unknown) => {
          throw parallel ? new ParallelQueryError() : error;
        },
      )
      .finally(() => {
        inFlight--;
        if (inFlight === 0) reported = false;
      });
  };
}

export function createDb(
  connectionString: string,
  { serialQueries = process.env.NODE_ENV !== 'production' } = {},
): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 3_000 });
  // An idle client erroring (e.g. Postgres restarting) must not crash the process.
  pool.on('error', () => {});
  if (serialQueries) pool.on('connect', guardSerialQueries);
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
