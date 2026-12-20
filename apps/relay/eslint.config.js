import { node } from '@tably/config/eslint';

// release/ is the generated venue copy (pnpm --filter @tably/relay package): built bundles, not source.
export default [{ ignores: ['release/**'] }, ...node];
