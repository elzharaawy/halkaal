import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    main: 'src/main.ts',
    // What an operator runs on a server from the same image (infra/staging): no source or dev tools there.
    'tools/migrate': 'scripts/migrate.ts',
    'tools/seed': 'scripts/seed.ts',
    'tools/plans-set-price': 'scripts/plans-set-price.ts',
    'tools/subscription-manual': 'scripts/subscription-manual.ts',
    'tools/relay-ca': 'scripts/relay-ca.ts',
  },
  splitting: false,
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  // Workspace packages ship TypeScript source, so bundle them; npm dependencies stay external.
  noExternal: [/^@tably\//],
});
