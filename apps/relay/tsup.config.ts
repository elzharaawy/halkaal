import { cpSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  // Self-contained: everything is bundled (workspace packages and npm dependencies), so dist/ runs on its own,
  // e.g. as the Windows service from Program Files (service/), with no node_modules next to it.
  noExternal: [/.*/],
  // Bundled CommonJS dependencies call require(); ESM output has none, so give them one.
  banner: {
    js: "import { createRequire as __tablyCreateRequire } from 'node:module'; const require = __tablyCreateRequire(import.meta.url);",
  },
  // tsup strips `node:` by default, but `node:sqlite` only exists with the prefix.
  removeNodeProtocol: false,
  // The SQLite migrations travel with the bundle (db.ts looks for dist/migrations first).
  onSuccess: async () => {
    cpSync('../../packages/db/migrations/sqlite', 'dist/migrations', { recursive: true });
  },
});
