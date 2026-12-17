import { healthResponseSchema } from '@tably/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import pkg from '../../package.json' with { type: 'json' };
import type { HealthChecker } from '../health';

export const healthRoutes: FastifyPluginAsyncZod<{ health: HealthChecker }> = async (
  app,
  { health },
) => {
  app.get(
    '/health',
    {
      schema: {
        tags: ['system'],
        summary: 'Service health: API, Postgres and Redis',
        response: { 200: healthResponseSchema, 503: healthResponseSchema },
      },
    },
    async (_req, reply) => {
      const checks = await health.check();
      const allOk = Object.values(checks).every((c) => c.status === 'ok');
      return reply.code(allOk ? 200 : 503).send({
        status: allOk ? 'ok' : 'degraded',
        service: 'tably-api',
        version: pkg.version,
        uptimeSeconds: Math.round(process.uptime()),
        checks,
      });
    },
  );
};
