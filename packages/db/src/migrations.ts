import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

/**
 * Absolute path of a migrations folder. Resolved through the package (not import.meta.url of this
 * file) so it still works when @tably/db is bundled into an app's dist output.
 */
export function migrationsFolder(dialect: 'pg' | 'sqlite'): string {
  const pkg = require.resolve('@tably/db/package.json');
  return path.join(path.dirname(pkg), 'migrations', dialect);
}
