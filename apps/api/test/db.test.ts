import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb, ParallelQueryError } from '../src/db';

const { db, pool } = createDb(process.env.DATABASE_URL!, { serialQueries: true });
afterAll(() => pool.end());

describe('parallel query guard', () => {
  it('rejects overlapping queries on one transaction client', async () => {
    const run = db.transaction(async (tx) => {
      await Promise.all([tx.execute(sql`select pg_sleep(0.05)`), tx.execute(sql`select 1`)]);
    });
    await expect(run).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ParallelQueryError ||
        (e instanceof Error && e.cause instanceof ParallelQueryError),
    );
  });

  it('allows the same queries one after another, and parallel queries on the pool', async () => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_sleep(0.01)`);
      await tx.execute(sql`select 1`);
    });
    // Outside a transaction each query takes its own client from the pool.
    await Promise.all([db.execute(sql`select 1`), db.execute(sql`select 2`)]);
  });
});
