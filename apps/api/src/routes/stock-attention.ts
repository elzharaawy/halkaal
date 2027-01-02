import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  stockAttentionSchema,
  uuidSchema,
  type StockAttention,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db } from '../db';
import { notFound } from '../errors';
import { loadAttention } from '../stock/attention';

const { locations } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

/** What needs a manager's eye at a location: sales that did not deduct, and stock below zero (design needs-attention). */
export const stockAttentionRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('inventory:view');

  app.get(
    '/locations/:locationId/stock-attention',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Sales sold without a recipe or that could not deduct, and negative stock',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
        response: { 200: stockAttentionSchema, ...errors },
      },
    },
    async (req): Promise<StockAttention> =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        return loadAttention(tx, loc, req.query.days);
      }),
  );
};
