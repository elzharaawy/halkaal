import { defineConfig } from 'drizzle-kit';
import { loadEnv } from './src/env';

loadEnv();

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/pg/schema.ts',
  out: './migrations/pg',
  // Migrations run as the schema owner, never as the RLS-restricted app role.
  dbCredentials: {
    url:
      process.env.DATABASE_OWNER_URL ?? 'postgres://tably_owner:tably_owner@localhost:5433/tably',
  },
  migrations: { schema: 'drizzle' },
  strict: true,
  verbose: true,
});
