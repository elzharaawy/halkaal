import { defineConfig } from 'vitest/config';

// Integration tests run against a real Postgres (tably_test) and need `pnpm db:up` first.
export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      QUEUES_ENABLED: 'false',
      RATE_LIMIT_ENABLED: 'false',
      JWT_SECRET: 'test-secret-test-secret-test-secret-123',
      STATUS_LINK_KEYS: 'test-status-link-key-test-status-link-key-1',
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? 'postgres://tably_app:tably_app@localhost:5433/tably_test',
      DATABASE_OWNER_URL:
        process.env.TEST_DATABASE_OWNER_URL ??
        'postgres://tably_owner:tably_owner@localhost:5433/tably_test',
      REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6380',
    },
  },
});
