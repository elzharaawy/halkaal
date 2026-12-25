import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionSecret } from './env.server';

afterEach(() => vi.unstubAllEnvs());

describe('sessionSecret', () => {
  it("refuses .env.example's secret and a missing one in production", () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SESSION_SECRET', 'dev-only-hq-session-secret-change-me-please');
    expect(() => sessionSecret()).toThrow(/SESSION_SECRET/);
    vi.stubEnv('SESSION_SECRET', '');
    expect(() => sessionSecret()).toThrow(/SESSION_SECRET/);
    vi.stubEnv('SESSION_SECRET', 'a-real-secret-made-for-this-deployment-xyz');
    expect(sessionSecret()).toBe('a-real-secret-made-for-this-deployment-xyz');
  });

  it('falls back to the development secret outside production', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SESSION_SECRET', '');
    expect(sessionSecret()).toMatch(/^dev-only/);
  });
});
