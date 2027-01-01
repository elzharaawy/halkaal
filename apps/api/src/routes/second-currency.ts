import {
  errorResponseSchema,
  secondCurrencyInputSchema,
  secondCurrencyRateInputSchema,
  secondCurrencySchema,
  uuidSchema,
} from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { loadSecondCurrency, setRate, setSecondCurrency } from '../receipts/second-currency';
import { placesOf } from './reports';

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const common = {
  tags: ['settings'],
  security: [{ bearerAuth: [] }],
  params: z.object({ businessId: uuidSchema }),
  response: { 200: secondCurrencySchema, ...errors },
};

/**
 * The second currency on printed bills (HQ > Settings > Taxes & currency). Whoever may type the rate does so for the whole
 * business, also from one venue: somebody has to each day. On, off and the rounding are the business's: `business:manage`.
 */
export const secondCurrencyRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const work = (req: FastifyRequest, businessId: string, change?: (tx: Tx) => Promise<void>) =>
    withTenant(db, req.user.org, async (tx) => {
      const venues = await placesOf(tx, req.user, businessId, undefined);
      await change?.(tx);
      return loadSecondCurrency(
        tx,
        businessId,
        venues.filter((v) => v.kind === 'venue'),
      );
    });

  app.get(
    '/businesses/:businessId/second-currency',
    {
      preHandler: app.requirePermission('currency:rate'),
      schema: {
        ...common,
        summary: 'The second currency on printed bills: its rate, and every rate before it',
      },
    },
    async (req) => work(req, req.params.businessId),
  );

  app.put(
    '/businesses/:businessId/second-currency/rate',
    {
      preHandler: app.requirePermission('currency:rate'),
      schema: {
        ...common,
        summary:
          "Today's rate for bills printed from now on; 409 RATE_JUMP when it is 20% or more from the last one and not confirmed",
        body: secondCurrencyRateInputSchema,
      },
    },
    async (req) =>
      work(req, req.params.businessId, (tx) =>
        setRate(tx, req.user, req.params.businessId, req.body),
      ),
  );

  app.put(
    '/businesses/:businessId/second-currency',
    {
      preHandler: app.requirePermission('business:manage'),
      schema: {
        ...common,
        summary: 'Turn the second currency on or off, and what its amount is rounded to',
        body: secondCurrencyInputSchema,
      },
    },
    async (req) =>
      work(req, req.params.businessId, async (tx) => {
        await assertBusinessExists(tx, req.params.businessId);
        assertBusinessWide(req.user, req.params.businessId);
        await setSecondCurrency(tx, req.user, req.params.businessId, req.body);
      }),
  );
};
