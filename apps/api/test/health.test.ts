import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers';

describe('GET /api/v1/health', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.app.close());

  it('reports the database as healthy', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    const body = res.json();
    expect(body.service).toBe('tably-api');
    expect(body.checks.database.status).toBe('ok');
    expect(['ok', 'down']).toContain(body.checks.redis.status);
    expect(res.statusCode).toBe(body.checks.redis.status === 'ok' ? 200 : 503);
  });

  it('serves the OpenAPI document', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/docs/json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toMatch(/^3\./);
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/health',
        '/api/v1/auth/login',
        '/api/v1/auth/pin-login',
        '/api/v1/me',
      ]),
    );
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });
});
