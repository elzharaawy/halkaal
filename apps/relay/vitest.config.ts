import { defineConfig } from 'vitest/config';

// These tests hash and check real PINs (argon2): on a busy machine one of them can need more than the usual 5 seconds.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000 } });
