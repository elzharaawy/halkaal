import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  HQ_PAGE_KEYS,
  hqPageKeySchema,
  navCountsSchema,
  pageFavouritesSchema,
  RELAY_OFFLINE_AFTER_MS,
  uuidSchema,
  type HqPageKey,
} from '@tably/domain';
import {
  and,
  asc,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lt,
  not,
  or,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertLocationAccess, locationScope } from '../authz';
import { loadAccounts } from '../customers/accounts';
import { countUnread } from '../notifications/feed';
import { oldRates } from '../receipts/second-currency';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { yesWithDraft } from '../quotations/write';
import { isLow, levelHere } from '../stock/low';

const {
  devices,
  invoices,
  creditTransfers,
  locations,
  onlineOrders,
  pageFavourites,
  stockItems,
  stockLevels,
  writeOffRequests,
} = schema;
const bearer = [{ bearerAuth: [] }];
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

/** Guest credit accounts over their limit in the businesses of these locations (an account works at all of them). */
async function overLimit(tx: Tx, where: SQL | undefined): Promise<number> {
  const rows = await tx
    .selectDistinct({ businessId: locations.businessId })
    .from(locations)
    .where(where);
  let n = 0;
  for (const { businessId } of rows)
    for (const a of (await loadAccounts(tx, businessId)).values()) if (a.overLimit) n++;
  return n;
}

/** Write-offs, or debts to move, that wait for somebody who may agree, in the businesses of these locations. */
async function toDecide(
  tx: Tx,
  where: SQL | undefined,
  requests: typeof writeOffRequests | typeof creditTransfers,
): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(requests)
    .where(
      and(
        eq(requests.status, 'waiting'),
        inArray(
          requests.businessId,
          tx.select({ id: locations.businessId }).from(locations).where(where),
        ),
      ),
    );
  return Number(row?.n ?? 0);
}

/** What HQ's sidebar needs beside `/me`: the live counts on its pages and the pages someone starred. */
export const hqShellRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/me/nav-counts',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['hq'],
        summary:
          'Live counts for the sidebar: stock below par, online orders waiting for an answer, devices offline, guest credit over its limit, write-offs and debts to move waiting, quotations to invoice, old rates of the second currency, my new notifications everywhere I may look (null = no permission)',
        security: bearer,
        querystring: z.object({ locationId: uuidSchema.optional() }),
        response: { 200: navCountsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const { locationId } = req.query;
        if (locationId) {
          const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
          if (!loc) throw notFound('Location not found');
          assertLocationAccess(c, loc);
        }
        const where = locationId ? eq(locations.id, locationId) : locationScope(c);
        const now = new Date();
        const n = (rows: { n: number }[]) => Number(rows[0]?.n ?? 0);

        // The inventory report's "Low stock": below par (each location counts by itself).
        const lowStock = c.perms.includes('inventory:view')
          ? n(
              await tx
                .select({ n: count() })
                .from(stockItems)
                .innerJoin(locations, eq(locations.businessId, stockItems.businessId))
                .leftJoin(stockLevels, levelHere)
                .where(and2(where, isLow(tx))),
            )
          : null;

        const ordersToReview = c.perms.includes('pos:use')
          ? n(
              await tx
                .select({ n: count() })
                .from(onlineOrders)
                .innerJoin(locations, eq(locations.id, onlineOrders.locationId))
                .where(
                  and2(where, eq(onlineOrders.status, 'pending'), gt(onlineOrders.expiresAt, now)),
                ),
            )
          : null;

        // Paired, seen before and silent now. Tablets at a location with a Relay talk to the Relay, not to the
        // cloud: only the Relay itself can be called offline there.
        const relay = alias(devices, 'relay');
        const hasRelay = exists(
          tx
            .select({ id: relay.id })
            .from(relay)
            .where(
              and(
                eq(relay.locationId, devices.locationId),
                eq(relay.kind, 'relay'),
                isNull(relay.revokedAt),
              ),
            ),
        );
        const offlineDevices = c.perms.includes('devices:manage')
          ? n(
              await tx
                .select({ n: count() })
                .from(devices)
                .innerJoin(locations, eq(locations.id, devices.locationId))
                .where(
                  and2(
                    where,
                    isNull(devices.revokedAt),
                    lt(devices.lastSeenAt, new Date(now.getTime() - RELAY_OFFLINE_AFTER_MS)),
                    or(eq(devices.kind, 'relay'), not(hasRelay)),
                  ),
                ),
            )
          : null;
        const creditOverLimit = c.perms.includes('customers:manage')
          ? await overLimit(tx, where)
          : null;
        const writeOffsWaiting =
          c.perms.includes('customers:write_off') && c.lid === null
            ? await toDecide(tx, where, writeOffRequests)
            : null;
        const transfersWaiting =
          c.perms.includes('credit:transfer') && c.lid === null
            ? await toDecide(tx, where, creditTransfers)
            : null;
        const quotationsToInvoice = c.perms.includes('quotations:manage')
          ? n(
              await tx
                .select({ n: count() })
                .from(invoices)
                .innerJoin(locations, eq(locations.id, invoices.locationId))
                .where(and2(where, yesWithDraft!)),
            )
          : null;
        const rates = c.perms.includes('currency:rate')
          ? await oldRates(
              tx,
              (
                await tx.selectDistinct({ id: locations.businessId }).from(locations).where(where)
              ).map((l) => l.id),
              now,
            )
          : null;
        return {
          lowStock,
          ordersToReview,
          offlineDevices,
          creditOverLimit,
          writeOffsWaiting,
          transfersWaiting,
          quotationsToInvoice,
          oldRates: rates,
          notifications: await countUnread(tx, c, now),
        };
      }),
  );

  app.get(
    '/me/page-favourites',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['hq'],
        summary: 'The HQ pages I starred in the sidebar, oldest first',
        security: bearer,
        response: { 200: pageFavouritesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const rows = await tx
          .select({ key: pageFavourites.pageKey })
          .from(pageFavourites)
          .where(eq(pageFavourites.membershipId, req.user.mid))
          .orderBy(asc(pageFavourites.createdAt), asc(pageFavourites.id));
        const known = new Set<string>(HQ_PAGE_KEYS);
        return { keys: rows.map((r) => r.key).filter((k): k is HqPageKey => known.has(k)) };
      }),
  );

  const params = z.object({ key: hqPageKeySchema });

  app.put(
    '/me/page-favourites/:key',
    {
      preHandler: app.requireUser,
      // A person's own shortcut, not the business's data: it works while HQ is read-only.
      config: { readOnlyOk: true },
      schema: {
        tags: ['hq'],
        summary: 'Star an HQ page (starring it again changes nothing)',
        security: bearer,
        params,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, (tx) =>
        tx
          .insert(pageFavourites)
          .values({ orgId: req.user.org, membershipId: req.user.mid, pageKey: req.params.key })
          .onConflictDoNothing(),
      );
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/me/page-favourites/:key',
    {
      preHandler: app.requireUser,
      // A person's own shortcut, not the business's data: it works while HQ is read-only.
      config: { readOnlyOk: true },
      schema: {
        tags: ['hq'],
        summary: 'Unstar an HQ page',
        security: bearer,
        params,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, (tx) =>
        tx
          .delete(pageFavourites)
          .where(
            and(
              eq(pageFavourites.membershipId, req.user.mid),
              eq(pageFavourites.pageKey, req.params.key),
            ),
          ),
      );
      return reply.code(204).send(null);
    },
  );
};
