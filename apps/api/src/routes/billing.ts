import { errorResponseSchema, planSchema, subscriptionViewSchema } from '@tably/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { allPlans, subscriptionView } from '../billing/plans';
import { withTenant, type Db } from '../db';

const bearer = [{ bearerAuth: [] }];
const errors = { 401: errorResponseSchema, 403: errorResponseSchema };

/** Plans and the organisation's subscription (phase 7 slice 1). Everyone signed in to HQ may see them. */
export const billingRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/plans',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['billing'],
        summary: 'The plans Tably sells, with their prices per location per month',
        security: bearer,
        response: { 200: z.object({ plans: z.array(planSchema) }), ...errors },
      },
    },
    async () => ({ plans: await allPlans(db) }),
  );

  app.get(
    '/me/subscription',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['billing'],
        summary: "The organisation's plan, status, trial and grace dates and locations in use",
        security: bearer,
        response: { 200: subscriptionViewSchema, ...errors },
      },
    },
    async (req) => withTenant(db, req.user.org, (tx) => subscriptionView(tx, req.user.org)),
  );
};
