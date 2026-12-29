import { defineConfig, devices } from '@playwright/test';

// Set E2E_API_PORT (and the others) to run the tests against their own servers when other ones use the defaults.
const HQ_PORT = Number(process.env.E2E_HQ_PORT ?? 4173);
const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const TERMINAL_PORT = Number(process.env.E2E_TERMINAL_PORT ?? 5175);
const KDS_PORT = Number(process.env.E2E_KDS_PORT ?? 5176);
const STOREFRONT_PORT = Number(process.env.E2E_STOREFRONT_PORT ?? 4174);
// Set by `pnpm test:e2e:fresh --parts=n`, which builds HQ and the storefront once for all its parts.
const built = !!process.env.E2E_BUILT;
/**
 * Like CI: own servers (never one already running), one retry, no `.only`. `pnpm test:e2e:fresh` (e2e/fresh.mjs) sets
 * E2E_FRESH with a freshly seeded database of its own.
 */
const ciLike = !!process.env.CI || !!process.env.E2E_FRESH;

// End-to-end tests run against the real API and the seeded Postgres (`pnpm db:up && pnpm db:migrate
// && pnpm db:seed`). Tests create their own uniquely named records so they can be re-run.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: ciLike,
  retries: ciLike ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${HQ_PORT}`,
    // Locally there are no retries, so keep the trace of any failure (test-results/<test>/trace.zip;
    // open with `pnpm --filter @tably/hq exec playwright show-trace <file>`). CI traces its retry.
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // Fails at once with a clear message when Postgres or Redis is down (else: a 60 s timeout, no reason).
      command: 'node e2e/check-services.mjs && pnpm --filter @tably/api exec tsx src/main.ts',
      url: `http://localhost:${API_PORT}/api/v1/health`,
      env: {
        API_PORT: String(API_PORT),
        RATE_LIMIT_ENABLED: 'false',
        LOG_LEVEL: 'warn',
        // The links in quotations lead to the storefront below.
        STOREFRONT_URL: `http://localhost:${STOREFRONT_PORT}`,
        // The payment processor's pages send the owner back here (phase 7).
        HQ_URL: `http://localhost:${HQ_PORT}`,
      },
      reuseExistingServer: !ciLike,
      timeout: 60_000,
    },
    {
      command: `${built ? '' : 'pnpm build && '}node server/main.mjs ./build/server/index.js`,
      url: `http://localhost:${HQ_PORT}/login`,
      env: {
        PORT: String(HQ_PORT),
        API_URL: `http://127.0.0.1:${API_PORT}`,
        SESSION_SECRET: 'e2e-session-secret-e2e-session-secret-1234',
        STOREFRONT_URL: `http://localhost:${STOREFRONT_PORT}`,
      },
      reuseExistingServer: !ciLike,
      timeout: 120_000,
    },
    {
      // The staff terminal (Vite dev server; it proxies /api to the API above). `--bypass-lock`: a
      // developer's own `pnpm dev` may already run this app on its usual port; ours has its own.
      command: `pnpm --filter @tably/terminal exec vite --port ${TERMINAL_PORT} --bypass-lock`,
      url: `http://localhost:${TERMINAL_PORT}/terminal/`,
      env: { VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: !ciLike,
      timeout: 60_000,
    },
    {
      // The kitchen display (Vite dev server; signs in as the seeded dev-kds-token device).
      command: `pnpm --filter @tably/kds exec vite --port ${KDS_PORT} --bypass-lock`,
      url: `http://localhost:${KDS_PORT}/kds/`,
      env: { VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: !ciLike,
      timeout: 60_000,
    },
    {
      // The guest storefront (phase 7), built and served like production: its CSP and headers are checked.
      command: `${built ? '' : 'pnpm --filter @tably/storefront build && '}pnpm --filter @tably/storefront start`,
      url: `http://localhost:${STOREFRONT_PORT}/`,
      env: {
        PORT: String(STOREFRONT_PORT),
        API_URL: `http://127.0.0.1:${API_PORT}`,
        NODE_ENV: 'production',
      },
      reuseExistingServer: !ciLike,
      timeout: 120_000,
    },
  ],
});
