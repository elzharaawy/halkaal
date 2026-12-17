import { migrationsFolder } from '@tably/db/migrations';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/** Apply migrations to the test database once per run (as the owner role). */
export default async function setup(): Promise<void> {
  const url =
    process.env.TEST_DATABASE_OWNER_URL ??
    'postgres://tably_owner:tably_owner@localhost:5433/tably_test';
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5_000 });
  try {
    await pool.query('select 1');
  } catch (err) {
    await pool.end();
    throw new Error(
      `API integration tests need Postgres at ${url.replace(/:[^:@/]+@/, ':***@')}. Run \`pnpm db:up\` first.`,
      { cause: err },
    );
  }
  await migrate(drizzle(pool), {
    migrationsFolder: migrationsFolder('pg'),
    migrationsSchema: 'drizzle',
  });
  await pool.end();
}
