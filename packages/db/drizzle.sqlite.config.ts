import { defineConfig } from 'drizzle-kit';

// The relay applies these migrations itself at startup (see apps/relay/src/db.ts).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/sqlite/schema.ts',
  out: './migrations/sqlite',
});
