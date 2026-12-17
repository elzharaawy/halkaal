import { migrationsFolder } from '@tably/db/migrations';
import { schema } from '@tably/db/sqlite';
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { migrate } from 'drizzle-orm/sqlite-proxy/migrator';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type RelayDb = SqliteRemoteDatabase<typeof schema>;

/**
 * Open the relay's SQLite database with Node's built-in driver (no native build step) and wrap it
 * in Drizzle through the sqlite-proxy adapter. Applies pending migrations.
 */
export async function openRelayDb(
  file: string,
): Promise<{ db: RelayDb; sqlite: DatabaseSync; close: () => void }> {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  const db = drizzle<typeof schema>(
    async (query, params, method) => {
      const stmt = sqlite.prepare(query);
      const args = params as never[];
      if (method === 'run') {
        stmt.run(...args);
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === 'get') {
        return { rows: (stmt.get(...args) as unknown as unknown[] | undefined) ?? [] };
      }
      return { rows: stmt.all(...args) as unknown as unknown[][] };
    },
    { schema },
  );

  await migrate(
    db,
    async (queries) => {
      sqlite.exec('BEGIN');
      try {
        for (const q of queries) sqlite.exec(q);
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    { migrationsFolder: migrationsFolder('sqlite') },
  );

  return { db, sqlite, close: () => sqlite.close() };
}
