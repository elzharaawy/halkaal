import { schema } from '@tably/db/pg';
import {
  billingInvoiceSchema,
  checkoutRequestSchema,
  errorResponseSchema,
  planSchema,
  redirectSchema,
  subscriptionViewSchema,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { conflict } from '../authz';
import { applyProcessorEvent, type BillingDeps } from '../billing/events';
import {
  allPlans,
  loadSubscription,
  planForCheckout,
  subscriptionView,
  venuesInUse,
} from '../billing/plans';
import { WebhookSignatureError } from '../billing/processor';
import { withTenant } from '../db';
import { AppError } from '../errors';

const bearer = [{ bearerAuth: [] }];
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  409: errorResponseSchema,
  502: errorResponseSchema,
};
const { subscriptions, users, organisations } = schema;

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Still allowed while HQ is read-only for an unpaid subscription (phase 7 §14.6). */
    readOnlyOk?: boolean;
  }
}

/** The processor failed: never pass its message (or a key) on as is. */
async function viaProcessor<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AppError) throw error;
    const status = (error as { status?: number }).status;
    if (status === 409)
      throw conflict(
        'This plan is not connected to the payment processor yet',
        'PRICE_NOT_CONNECTED',
      );
    throw new AppError(502, 'PROCESSOR_ERROR', 'The payment processor did not answer; try again');
  }
}

/**
 * Plans, the organisation's subscription and paying for it (phase 7 slices 1-2). Everyone signed in to HQ sees the
 * plan; `billing:manage` (owners) goes to the processor's checkout and portal and sees invoices. The processor's
 * webhooks are the only thing that changes a subscription.
 */
export const billingRoutes: FastifyPluginAsyncZod<
  Omit<BillingDeps, 'processor'> & {
    /** Null: Tably runs without a payment processor (plan §0); plans are kept by hand. */
    processor: BillingDeps['processor'] | null;
    production: boolean;
    billingContact: string | null;
  }
> = async (app, deps) => {
  const { db, processor, hqUrl, production, billingContact } = deps;
  /** With no processor there is no card to take: HQ shows how to contact Tably instead. */
  const requireProcessor = () => {
    if (!processor)
      throw conflict(
        'Tably takes no card payments here yet: contact Tably to pay or change your plan',
        'NO_PAYMENT_PROCESSOR',
      );
    return processor;
  };
  const manage = app.requirePermission('billing:manage');
  const planPage = `${hqUrl}/settings/plan`;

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
    async (req) =>
      withTenant(db, req.user.org, (tx) =>
        subscriptionView(tx, req.user.org, processor?.name ?? null, new Date(), billingContact),
      ),
  );

  app.post(
    '/billing/checkout',
    {
      preHandler: manage,
      config: { readOnlyOk: true },
      schema: {
        tags: ['billing'],
        summary: "Start the processor's checkout for a plan; answers the page to send the owner to",
        security: bearer,
        body: checkoutRequestSchema,
        response: { 200: redirectSchema, ...errors },
      },
    },
    async (req) => {
      const processor = requireProcessor();
      const c = req.user;
      const found = await planForCheckout(db, req.body.planKey);
      if (!found) throw new AppError(400, 'VALIDATION_ERROR', 'Unknown plan');
      const { plan, processorPriceId } = found;
      // Going live is blocked until Tably's operator has set real prices (§14.5).
      if (production && plan.priceIsPlaceholder)
        throw conflict('Plan prices are not set yet', 'PRICES_NOT_SET');
      const ctx = await withTenant(db, c.org, async (tx) => {
        const { row } = await loadSubscription(tx, c.org);
        const [org] = await tx
          .select({ name: organisations.name })
          .from(organisations)
          .where(eq(organisations.id, c.org));
        const [user] = await tx
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, c.sub));
        return { row, org: org!, email: user?.email ?? null, venues: await venuesInUse(tx, c.org) };
      });
      const { row } = ctx;
      const { url, customerId } = await viaProcessor(() =>
        processor.createCheckout({
          orgId: c.org,
          customerId: row.processor === processor.name ? row.processorCustomerId : null,
          email: ctx.email,
          organisationName: ctx.org.name,
          planKey: plan.key,
          priceId: processorPriceId,
          priceMinor: plan.priceMinor,
          quantity: Math.max(1, ctx.venues),
          trialEndsAt: row.status === 'trialing' ? row.trialEndsAt : null,
          successUrl: `${planPage}?checkout=done`,
          cancelUrl: planPage,
        }),
      );
      if (row.processor !== processor.name || row.processorCustomerId !== customerId)
        await withTenant(db, c.org, (tx) =>
          tx
            .update(subscriptions)
            .set({
              processor: processor.name,
              processorCustomerId: customerId,
              processorSubscriptionId: null,
            })
            .where(eq(subscriptions.orgId, c.org)),
        );
      return { url };
    },
  );

  app.post(
    '/billing/portal',
    {
      preHandler: manage,
      config: { readOnlyOk: true },
      schema: {
        tags: ['billing'],
        summary: "The processor's page to change the card, see invoices or cancel",
        security: bearer,
        response: { 200: redirectSchema, ...errors },
      },
    },
    async (req) => {
      const processor = requireProcessor();
      const { row } = await withTenant(db, req.user.org, (tx) =>
        loadSubscription(tx, req.user.org),
      );
      if (row.processor !== processor.name || !row.processorCustomerId)
        throw conflict('Choose a plan first: there is no card on file yet', 'NO_BILLING_ACCOUNT');
      const customerId = row.processorCustomerId;
      return viaProcessor(() => processor.createPortal({ customerId, returnUrl: planPage }));
    },
  );

  app.get(
    '/billing/invoices',
    {
      preHandler: manage,
      schema: {
        tags: ['billing'],
        summary: "Tably's invoices to this organisation, from the processor",
        security: bearer,
        response: { 200: z.object({ invoices: z.array(billingInvoiceSchema) }), ...errors },
      },
    },
    async (req) => {
      const { row } = await withTenant(db, req.user.org, (tx) =>
        loadSubscription(tx, req.user.org),
      );
      if (!processor || row.processor !== processor.name || !row.processorCustomerId)
        return { invoices: [] };
      const customerId = row.processorCustomerId;
      // Choosing a plan again during the trial makes another $0.00 invoice for the same days: the latest says it all.
      const trials = new Set<string>();
      const list = (await viaProcessor(() => processor.listInvoices(customerId))).filter((i) => {
        if (i.amountMinor !== 0 || !i.periodEnd) return true;
        const until = i.periodEnd.toISOString();
        return !trials.has(until) && !!trials.add(until);
      });
      return {
        invoices: list.map((i) => ({
          ...i,
          date: i.date.toISOString(),
          periodStart: i.periodStart?.toISOString() ?? null,
          periodEnd: i.periodEnd?.toISOString() ?? null,
        })),
      };
    },
  );

  // The processor's webhooks: public, signed. The signature covers the exact bytes, so this route reads the raw body.
  // Without a processor there is no webhook to take.
  if (!processor) return;
  await app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    );
    hook.post(
      '/billing/webhook',
      {
        config: { readOnlyOk: true, rateLimit: { max: 600, timeWindow: '1 minute' } },
        schema: {
          tags: ['billing'],
          summary:
            "The payment processor's signed webhooks (the only thing that changes a subscription)",
          response: { 200: z.object({ outcome: z.string() }), 400: errorResponseSchema },
        },
      },
      async (req) => {
        let event;
        try {
          event = processor.readWebhook(String(req.body ?? ''), req.headers);
        } catch (error) {
          if (error instanceof WebhookSignatureError || error instanceof SyntaxError)
            throw new AppError(
              400,
              'INVALID_SIGNATURE',
              'The webhook is not signed by the processor',
            );
          throw error;
        }
        return { outcome: await applyProcessorEvent({ ...deps, processor, log: req.log }, event) };
      },
    );
  });
};
