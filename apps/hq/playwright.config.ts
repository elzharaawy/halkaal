import { defineConfig, devices } from '@playwright/test';

const HQ_PORT = 4173;
// Set E2E_API_PORT to run the tests against their own API when another one already uses :4000.
const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const TERMINAL_PORT = 5175;
const KDS_PORT = 5176;

// End-to-end tests run against the real API and the seeded Postgres (`pnpm db:up && pnpm db:migrate
// && pnpm db:seed`). Tests create their own uniquely named records so they can be re-run.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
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
      env: { API_PORT: String(API_PORT), RATE_LIMIT_ENABLED: 'false', LOG_LEVEL: 'warn' },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'pnpm build && pnpm exec react-router-serve ./build/server/index.js',
      url: `http://localhost:${HQ_PORT}/login`,
      env: {
        PORT: String(HQ_PORT),
        API_URL: `http://127.0.0.1:${API_PORT}`,
        SESSION_SECRET: 'e2e-session-secret-e2e-session-secret-1234',
      },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      // The staff terminal (Vite dev server; it proxies /api to the API above).
      command: `pnpm --filter @tably/terminal exec vite --port ${TERMINAL_PORT}`,
      url: `http://localhost:${TERMINAL_PORT}/terminal/`,
      env: { VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      // The kitchen display (Vite dev server; signs in as the seeded dev-kds-token device).
      command: `pnpm --filter @tably/kds exec vite --port ${KDS_PORT}`,
      url: `http://localhost:${KDS_PORT}/kds/`,
      env: { VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
