// Applies the Postgres migrations as the schema owner, like `pnpm db:migrate`, from the built image: a server has no
// drizzle-kit. The same files and the same log (`drizzle.__drizzle_migrations`), so either can follow the other.
import { migrationsFolder } from '@tably/db/migrations';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error('DATABASE_OWNER_URL is not set (migrations run as the schema owner)');
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  await migrate(drizzle(pool), {
    migrationsFolder: migrationsFolder('pg'),
    migrationsSchema: 'drizzle',
  });
  const { rows } = await pool.query<{ n: string }>(
    'select count(*) as n from drizzle.__drizzle_migrations',
  );
  console.info(`migrate: ${rows[0]!.n} migrations applied`);
} finally {
  await pool.end();
}
