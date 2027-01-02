import { schema } from '@tably/db/pg';
import {
  accessOf,
  errorResponseSchema,
  publicQuotationAnswerSchema,
  publicQuotationRequestSchema,
  publicQuotationSchema,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { loadSubscription } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { AppError } from '../errors';
import { TOKEN_PATTERN } from '../online/online-orders';
import { publicQuotation } from '../quotations/view';
import { answerQuotation, quotationTokenHash } from '../quotations/write';

/** Unknown, withdrawn, of a deleted customer or of an organisation out of service: all the same answer. */
const noQuotation = () => new AppError(404, 'NOT_FOUND', 'No such quotation');

/**
 * What a customer sees and does with a quotation's secret link (docs/phase-9-plan.md §7.12). The token travels in the body,
 * never in an address the API logs; it finds ids through `public_quotation_by_token`, and the rest is read as that tenant.
 */
export const publicQuotationRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    reply.header('cache-control', 'no-store');
    return payload;
  });
  async function resolve<T>(
    token: string,
    work: (tx: Tx, quotationId: string, versionId: string) => Promise<T>,
  ): Promise<T> {
    if (!TOKEN_PATTERN.test(token)) throw noQuotation();
    const { rows } = await db.execute<{ org_id: string; quotation_id: string; version_id: string }>(
      sql`select org_id, quotation_id, version_id from public_quotation_by_token(${quotationTokenHash(token)})`,
    );
    const found = rows[0];
    if (!found) throw noQuotation();
    return withTenant(db, found.org_id, async (tx) => {
      const sub = await loadSubscription(tx, found.org_id).catch(() => null);
      if (!sub || accessOf(sub.state, new Date()) === 'read_only') throw noQuotation();
      return work(tx, found.quotation_id, found.version_id);
    });
  }
  const shown = async (tx: Tx, quotationId: string, versionId: string) => {
    const view = await publicQuotation(tx, quotationId, versionId);
    if (!view) throw noQuotation();
    return view;
  };
  const errors = {
    400: errorResponseSchema,
    404: errorResponseSchema,
    409: errorResponseSchema,
    429: errorResponseSchema,
  };

  /** Per link, wherever it is opened: a route's own limit counts the address only, and only one of those runs. */
  const perLink = app.createRateLimit({
    max: 10,
    timeWindow: '10 minutes',
    keyGenerator: (req: FastifyRequest) =>
      `quotation-link|${quotationTokenHash((req.body as { token: string }).token)}`,
  });

  app.post(
    '/public/quotations/view',
    {
      config: {
        rateLimit: {
          max: 240,
          timeWindow: '1 minute',
          keyGenerator: (req: FastifyRequest) => `quotation|${req.ip}`,
        },
      },
      bodyLimit: 1024,
      schema: {
        tags: ['public'],
        summary: 'A quotation, by the secret in its link',
        body: publicQuotationRequestSchema,
        response: { 200: publicQuotationSchema, ...errors },
      },
    },
    async (req) => resolve(req.body.token, shown),
  );

  app.post(
    '/public/quotations/answer',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
          keyGenerator: (req: FastifyRequest) => `quotation-answer|${req.ip}`,
        },
      },
      bodyLimit: 4 * 1024,
      schema: {
        tags: ['public'],
        summary: 'Say yes or no, once. A yes makes a draft invoice; nothing is paid or booked',
        body: publicQuotationAnswerSchema,
        response: { 200: publicQuotationSchema, ...errors },
      },
    },
    async (req) => {
      const { isAllowed, isExceeded } = { isExceeded: false, ...(await perLink(req)) };
      if (!isAllowed && isExceeded)
        throw new AppError(429, 'RATE_LIMITED', 'Too many answers: wait ten minutes');
      return resolve(req.body.token, async (tx, quotationId, versionId) => {
        const [q] = await tx
          .select()
          .from(schema.quotations)
          .where(eq(schema.quotations.id, quotationId));
        const { answer, name, reason } = req.body;
        await answerQuotation(tx, q!, { versionId, answer, name, reason, recordedBy: null });
        return shown(tx, quotationId, versionId);
      });
    },
  );
};
