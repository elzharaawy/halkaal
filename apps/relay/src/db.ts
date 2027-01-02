import { migrationsFolder } from '@tably/db/migrations';
import { schema } from '@tably/db/sqlite';
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { migrate } from 'drizzle-orm/sqlite-proxy/migrator';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export type RelayDb = SqliteRemoteDatabase<typeof schema>;

/**
 * The built Relay is self-contained (it runs as a Windows service from its own folder): its migrations sit next
 * to it in dist/migrations. Run from source, they come from @tably/db.
 */
function sqliteMigrations(): string {
  const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
  return existsSync(path.join(bundled, 'meta', '_journal.json'))
    ? bundled
    : migrationsFolder('sqlite');
}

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
    { migrationsFolder: sqliteMigrations() },
  );

  return { db, sqlite, close: () => sqlite.close() };
}
