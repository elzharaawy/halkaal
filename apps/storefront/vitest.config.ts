import { defineConfig } from 'vitest/config';

// Unit tests only (the React Router plugin is for builds).
export default defineConfig({
  test: { exclude: ['node_modules/**', 'build/**'], passWithNoTests: true },
});
