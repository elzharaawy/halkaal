import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  MAX_TABLE_REQUESTS_PER_ADDRESS,
  newId,
  publicTableSchema,
  tableCodeRequestSchema,
  tableQuoteRequestSchema,
  tableQuoteSchema,
  tableRequestInputSchema,
  tableRequestResultSchema,
  tableStatusRequestSchema,
  tableStatusSchema,
} from '@tably/domain';
import { priceBasket } from '@tably/pos-core';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { conflict } from '../authz';
import type { Db, Tx } from '../db';
import { AppError } from '../errors';
import type { HumanCheck } from '../online/human-check';
import { statusToken, tokenHash, tokenOf } from '../online/online-orders';
import {
  answerBy,
  assertTableOpen,
  assertTableRoom,
  expireTableRequests,
  lockTable,
  publicTableRequest,
  requestsOfPhone,
  tableClosedReason,
  tableLinesOf,
  tableOfCode,
  tableRequestHash,
} from '../online/table-requests';
import { assertHuman, onlineMenu, resolveStorefront, type PublicTenant } from './public';

const { tableRequests, storefronts, businesses } = schema;
const params = z.object({ slug: z.string().max(64) });

/** Guests of one venue share its Wi-Fi address, so these are per address and storefront, and roomy. */
const perAddress = (what: string, max: number, timeWindow: string) => ({
  rateLimit: {
    max,
    timeWindow,
    keyGenerator: (req: { ip: string; params: unknown }) =>
      `${what}|${req.ip}|${String((req.params as { slug?: string }).slug ?? '').toLowerCase()}`,
  },
});

/**
 * Orders from the table by QR for guests (docs/phase-8-plan.md §10), inside the public API: the code goes in the body, never
 * in an address, every answer is `no-store`, and none says anything of the table's bill.
 */
export const publicTableRoutes: FastifyPluginAsyncZod<{
  db: Db;
  statusKeys: string[];
  human: { check: HumanCheck | null };
}> = async (app, { db, statusKeys, human }) => {
  const errors = {
    400: errorResponseSchema,
    404: errorResponseSchema,
    409: errorResponseSchema,
    429: errorResponseSchema,
    503: errorResponseSchema,
  };
  const closed = (tx: Tx, t: PublicTenant) =>
    tableClosedReason(tx, t.storefrontId, human.check === null);

  app.post(
    '/public/storefronts/:slug/table',
    {
      config: perAddress('table', 240, '1 minute'),
      bodyLimit: 1024,
      schema: {
        tags: ['public'],
        summary: 'The table a QR code belongs to, and whether it takes orders now',
        params,
        body: tableCodeRequestSchema,
        response: { 200: publicTableSchema, ...errors },
      },
    },
    async (req) =>
      resolveStorefront(db, req.params.slug, async (tx, t) => {
        const table = await tableOfCode(tx, t.locationId, req.body.code);
        const reason = await closed(tx, t);
        return { table: table.name, open: reason === null, closedReason: reason };
      }),
  );

  app.post(
    '/public/storefronts/:slug/table/quotes',
    {
      config: perAddress('table-quote', 240, '1 minute'),
      bodyLimit: 32 * 1024,
      schema: {
        tags: ['public'],
        summary: 'Price a basket for the table from the menu: prices, tax per line, totals',
        params,
        body: tableQuoteRequestSchema,
        response: { 200: tableQuoteSchema, ...errors },
      },
    },
    async (req) =>
      resolveStorefront(db, req.params.slug, async (tx, t) => {
        await tableOfCode(tx, t.locationId, req.body.code);
        assertTableOpen(await closed(tx, t));
        return priceBasket({ menu: await onlineMenu(tx, t), lines: req.body.lines });
      }),
  );

  app.post(
    '/public/storefronts/:slug/table/requests',
    {
      config: perAddress('table-request', MAX_TABLE_REQUESTS_PER_ADDRESS, '10 minutes'),
      bodyLimit: 32 * 1024,
      schema: {
        tags: ['public'],
        summary:
          'Send an order from the table: priced again by the server, it waits for a waiter to accept it',
        params,
        body: tableRequestInputSchema,
        response: {
          200: tableRequestResultSchema,
          201: tableRequestResultSchema,
          403: errorResponseSchema,
          ...errors,
        },
      },
    },
    async (req, reply) => {
      const body = req.body;
      const hash = tableRequestHash(body);
      const again = async (tx: Tx, t: PublicTenant) => {
        const [row] = await tx
          .select()
          .from(tableRequests)
          .where(
            and(
              eq(tableRequests.storefrontId, t.storefrontId),
              eq(tableRequests.idempotencyKey, body.idempotencyKey),
            ),
          );
        if (!row) return null;
        if (row.requestHash !== hash)
          throw conflict('This was already sent with a different order', 'IDEMPOTENCY_KEY_REUSED');
        const token = tokenOf(statusKeys, row.id, row.statusTokenHash);
        if (!token)
          throw conflict('This was sent a while ago: start a new order', 'CHECKOUT_TOO_OLD');
        return { token, request: publicTableRequest(row) };
      };
      // Sent before (a double tap, a retry after a lost answer): the same request, and no second check. Something new must
      // pass the check first, and there is no point in asking when the table takes nothing.
      const repeat = await resolveStorefront(db, req.params.slug, async (tx, t) => {
        const before = await again(tx, t);
        if (before) return before;
        await tableOfCode(tx, t.locationId, body.code);
        assertTableOpen(await closed(tx, t));
        return null;
      });
      if (repeat) return reply.code(200).send(repeat);
      await assertHuman(human.check!, body.humanToken, req.ip);
      const out = await resolveStorefront(db, req.params.slug, async (tx, t) => {
        const table = await tableOfCode(tx, t.locationId, body.code);
        await lockTable(tx, table.id);
        const before = await again(tx, t);
        if (before) return { created: false, result: before };
        assertTableOpen(await closed(tx, t));
        const now = new Date();
        await expireTableRequests(tx, t.locationId, now);
        await assertTableRoom(tx, table.id, now);
        const menu = await onlineMenu(tx, t);
        const priced = priceBasket({ menu, lines: body.lines });
        if (priced.problems.length > 0)
          throw new AppError(
            409,
            'BASKET_CHANGED',
            'Some items in your order changed: check your order again',
            { problems: priced.problems },
          );
        const [business] = await tx
          .select({ currency: businesses.currency })
          .from(storefronts)
          .innerJoin(businesses, eq(businesses.id, storefronts.businessId))
          .where(eq(storefronts.id, t.storefrontId));
        const id = newId();
        const token = statusToken(statusKeys[0]!, id);
        const [row] = await tx
          .insert(tableRequests)
          .values({
            id,
            orgId: t.orgId,
            businessId: t.businessId,
            locationId: t.locationId,
            storefrontId: t.storefrontId,
            tableId: table.id,
            tableName: table.name,
            idempotencyKey: body.idempotencyKey,
            requestHash: hash,
            statusTokenHash: tokenHash(token),
            lines: await tableLinesOf(tx, menu, body.lines),
            subtotalMinor: priced.subtotalMinor,
            taxMinor: priced.taxMinor,
            totalMinor: priced.totalMinor,
            currency: business!.currency,
            expiresAt: answerBy(now),
          })
          .returning();
        return { created: true, result: { token, request: publicTableRequest(row!) } };
      });
      return reply.code(out.created ? 201 : 200).send(out.result);
    },
  );

  app.post(
    '/public/storefronts/:slug/table/status',
    {
      // Every phone at the venue asks every few seconds, all from one address.
      config: perAddress('table-status', 1200, '1 minute'),
      bodyLimit: 4 * 1024,
      schema: {
        tags: ['public'],
        summary: "What became of a phone's own orders from the table, by its tokens",
        params,
        body: tableStatusRequestSchema,
        response: { 200: tableStatusSchema, ...errors },
      },
    },
    async (req) =>
      resolveStorefront(db, req.params.slug, async (tx, t) => ({
        requests: await requestsOfPhone(tx, t, req.body.tokens.map(tokenHash)),
      })),
  );
};
