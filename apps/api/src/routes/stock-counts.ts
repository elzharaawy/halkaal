import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  INVENTORY_ACCOUNT,
  startStockCountSchema,
  stockCountLinesInputSchema,
  stockCountSchema,
  stockCountsSchema,
  stockLevelsSchema,
  stockMovementsSchema,
  tradingDay,
  uuidSchema,
  type CurrencyCode,
  type StockCategory,
  type StockCount,
  type StockCountSummary,
  type StockMovementKind,
} from '@tably/domain';
import { openingStockEntry } from '@tably/ledger';
import { receive, StockError } from '@tably/stock';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
import { lockLevel, recordStep } from '../stock/levels';

const {
  businesses,
  locations,
  memberships,
  users,
  stockItems,
  stockLevels,
  stockMovements,
  stockCounts,
  stockCountLines,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });
const idParam = z.object({ id: uuidSchema });

type CountRow = typeof stockCounts.$inferSelect;

export const stockCountRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('inventory:view');
  const count = app.requirePermission('inventory:count');
  /** Looking at counts is for anyone who may view stock or run counts. */
  const viewOrCount = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!req.user.perms.includes('inventory:view') && !req.user.perms.includes('inventory:count'))
      throw forbidden('Missing permission inventory:view', 'MISSING_PERMISSION');
  };

  async function whoAmI(tx: Tx, membershipId: string) {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  async function locationOf(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(req.user, loc);
    return loc;
  }

  async function countOf(tx: Tx, req: FastifyRequest, id: string, lock = false) {
    const q = tx.select().from(stockCounts).where(eq(stockCounts.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Stock count not found');
    assertLocationAccess(req.user, { id: row.locationId, businessId: row.businessId });
    return row;
  }

  async function toCount(tx: Tx, row: CountRow): Promise<StockCount> {
    const lines = await tx
      .select()
      .from(stockCountLines)
      .where(eq(stockCountLines.countId, row.id))
      .orderBy(asc(stockCountLines.countedAt), asc(stockCountLines.id));
    return {
      ...summaryOf(
        row,
        lines.length,
        lines.reduce((s, l) => s + (l.valueMinor ?? 0), 0),
      ),
      lines: lines.map((l) => ({
        stockItemId: l.stockItemId,
        countedMilli: l.countedMilli,
        valueMinor: l.valueMinor,
        countedByName: l.countedByName,
        countedAt: l.countedAt.toISOString(),
      })),
    };
  }

  const summaryOf = (
    row: CountRow,
    lineCount: number,
    totalValueMinor: number,
  ): StockCountSummary => ({
    id: row.id,
    locationId: row.locationId,
    kind: row.kind as StockCountSummary['kind'],
    status: row.status as StockCountSummary['status'],
    startedByName: row.startedByName,
    startedAt: row.startedAt.toISOString(),
    postedByName: row.postedByName,
    postedAt: row.postedAt?.toISOString() ?? null,
    entryDate: row.entryDate,
    lineCount,
    totalValueMinor,
  });

  // ─── what a location holds ─────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/stock-levels',
    {
      preHandler: viewOrCount,
      schema: {
        tags: ['inventory'],
        summary: 'Quantity and value of every stock item this location holds',
        security: bearer,
        params: locationParam,
        response: { 200: stockLevelsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await locationOf(tx, req, req.params.locationId);
        const rows = await tx
          .select()
          .from(stockLevels)
          .where(eq(stockLevels.locationId, req.params.locationId));
        return {
          locationId: req.params.locationId,
          levels: rows.map((r) => ({
            stockItemId: r.stockItemId,
            qtyMilli: r.qtyMilli,
            valueMinor: r.valueMinor,
          })),
        };
      }),
  );

  app.get(
    '/locations/:locationId/stock-items/:itemId/movements',
    {
      preHandler: view,
      schema: {
        tags: ['inventory'],
        summary: 'The latest movements of a stock item at a location, newest first',
        security: bearer,
        params: z.object({ locationId: uuidSchema, itemId: uuidSchema }),
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
        response: { 200: stockMovementsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await locationOf(tx, req, req.params.locationId);
        const rows = await tx
          .select()
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.locationId, req.params.locationId),
              eq(stockMovements.stockItemId, req.params.itemId),
            ),
          )
          .orderBy(desc(stockMovements.occurredAt), desc(stockMovements.id))
          .limit(req.query.limit);
        return {
          stockItemId: req.params.itemId,
          locationId: req.params.locationId,
          movements: rows.map((m) => ({
            id: m.id,
            kind: m.kind as StockMovementKind,
            qtyMilli: m.qtyMilli,
            valueMinor: m.valueMinor,
            occurredAt: m.occurredAt.toISOString(),
            sourceType: m.sourceType,
            sourceId: m.sourceId,
            note: m.note,
            byName: m.byName,
          })),
        };
      }),
  );

  // ─── counts ────────────────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/stock-counts',
    {
      preHandler: viewOrCount,
      schema: {
        tags: ['inventory'],
        summary: 'Stock counts of a location, newest first',
        security: bearer,
        params: locationParam,
        response: { 200: stockCountsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await locationOf(tx, req, req.params.locationId);
        const rows = await tx
          .select()
          .from(stockCounts)
          .where(eq(stockCounts.locationId, req.params.locationId))
          .orderBy(desc(stockCounts.startedAt));
        const totals = await tx
          .select({
            countId: stockCountLines.countId,
            lines: sql<string>`count(*)`,
            value: sql<string>`coalesce(sum(${stockCountLines.valueMinor}), 0)`,
          })
          .from(stockCountLines)
          .innerJoin(stockCounts, eq(stockCounts.id, stockCountLines.countId))
          .where(eq(stockCounts.locationId, req.params.locationId))
          .groupBy(stockCountLines.countId);
        const byCount = new Map(totals.map((t) => [t.countId, t]));
        return {
          counts: rows.map((r) =>
            summaryOf(
              r,
              Number(byCount.get(r.id)?.lines ?? 0),
              Number(byCount.get(r.id)?.value ?? 0),
            ),
          ),
        };
      }),
  );

  app.post(
    '/locations/:locationId/stock-counts',
    {
      preHandler: count,
      schema: {
        tags: ['inventory'],
        summary:
          'Start the first count (opening stock) of a location; answers the one in progress if there is one',
        security: bearer,
        params: locationParam,
        body: startStockCountSchema,
        response: { 200: stockCountSchema, 201: stockCountSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { created, result } = await withTenant(db, req.user.org, async (tx) => {
        const loc = await locationOf(tx, req, req.params.locationId);
        const existing = await tx
          .select()
          .from(stockCounts)
          .where(and(eq(stockCounts.locationId, loc.id), eq(stockCounts.kind, req.body.kind)));
        if (existing.some((c) => c.status === 'posted'))
          throw conflict(
            'This location already has its opening stock. Use a regular count from now on.',
            'FIRST_COUNT_DONE',
          );
        const open = existing.find((c) => c.status !== 'posted');
        if (open) return { created: false, result: await toCount(tx, open) };
        try {
          const row = await tx.transaction(async (sp) => {
            const [r] = await sp
              .insert(stockCounts)
              .values({
                orgId: req.user.org,
                businessId: loc.businessId,
                locationId: loc.id,
                kind: req.body.kind,
                status: 'open',
                startedByName: await whoAmI(sp, req.user.mid),
              })
              .returning();
            return r!;
          });
          return { created: true, result: await toCount(tx, row) };
        } catch (err) {
          if (isUniqueViolation(err))
            throw conflict('A count of this location is already in progress', 'COUNT_OPEN');
          throw err;
        }
      });
      return reply.code(created ? 201 : 200).send(result);
    },
  );

  app.get(
    '/stock-counts/:id',
    {
      preHandler: viewOrCount,
      schema: {
        tags: ['inventory'],
        summary: 'A stock count with its lines',
        security: bearer,
        params: idParam,
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        toCount(tx, await countOf(tx, req, req.params.id)),
      ),
  );

  app.put(
    '/stock-counts/:id/lines',
    {
      preHandler: count,
      schema: {
        tags: ['inventory'],
        summary:
          'Save counted quantities (and, on a first count, what they cost); counting again overwrites',
        security: bearer,
        params: idParam,
        body: stockCountLinesInputSchema,
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await countOf(tx, req, req.params.id, true);
        if (row.status === 'posted') throw conflict('This count is already posted', 'COUNT_POSTED');
        const ids = [...new Set(req.body.lines.map((l) => l.stockItemId))];
        const items = await tx
          .select({ id: stockItems.id, isActive: stockItems.isActive })
          .from(stockItems)
          .where(and(inArray(stockItems.id, ids), eq(stockItems.businessId, row.businessId)));
        if (items.length !== ids.length)
          throw new AppError(400, 'INVALID_REFERENCE', 'Unknown stock item for this business');
        if (items.some((i) => !i.isActive))
          throw new AppError(400, 'ITEM_ARCHIVED', 'An archived stock item cannot be counted');
        const who = await whoAmI(tx, req.user.mid);
        for (const l of req.body.lines) {
          const values = {
            countedMilli: l.countedMilli,
            valueMinor: l.valueMinor ?? null,
            countedAt: new Date(),
            countedByName: who,
          };
          await tx
            .insert(stockCountLines)
            .values({ orgId: req.user.org, countId: row.id, stockItemId: l.stockItemId, ...values })
            .onConflictDoUpdate({
              target: [stockCountLines.countId, stockCountLines.stockItemId],
              set: values,
            });
        }
        return toCount(tx, row);
      }),
  );

  app.post(
    '/stock-counts/:id/post',
    {
      preHandler: count,
      schema: {
        tags: ['inventory'],
        summary:
          "Post a first count: the counted stock becomes the location's opening stock (inventory up, owner's equity up)",
        security: bearer,
        params: idParam,
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await countOf(tx, req, req.params.id, true);
        if (row.status === 'posted') throw conflict('This count is already posted', 'COUNT_POSTED');
        // What goes into the books as opening stock is decided by someone who manages inventory.
        if (!req.user.perms.includes('inventory:manage'))
          throw forbidden('Posting opening stock needs inventory:manage', 'MISSING_PERMISSION');

        const items = await tx
          .select()
          .from(stockItems)
          .where(and(eq(stockItems.businessId, row.businessId), eq(stockItems.isActive, true)))
          .orderBy(asc(stockItems.name));
        const lines = await tx
          .select()
          .from(stockCountLines)
          .where(eq(stockCountLines.countId, row.id));
        const lineOf = new Map(lines.map((l) => [l.stockItemId, l]));
        const missing = items.filter((i) => !lineOf.has(i.id));
        if (missing.length > 0)
          throw new AppError(
            409,
            'UNCOUNTED_ITEMS',
            `${missing.length} stock item${missing.length === 1 ? ' is' : 's are'} not counted yet (enter 0 for none)`,
            { count: missing.length, names: missing.slice(0, 10).map((i) => i.name) },
          );
        const uncosted = items.filter((i) => {
          const l = lineOf.get(i.id)!;
          return l.countedMilli > 0 && l.valueMinor === null;
        });
        if (uncosted.length > 0)
          throw new AppError(
            409,
            'MISSING_COST',
            `${uncosted.length} counted item${uncosted.length === 1 ? ' has' : 's have'} no cost yet`,
            { count: uncosted.length, names: uncosted.slice(0, 10).map((i) => i.name) },
          );

        const [place] = await tx
          .select({ location: locations, currency: businesses.currency })
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, row.locationId));
        if (!place) throw notFound('Location not found');
        const now = new Date();
        const entryDate = tradingDay(now, place.location.timezone, place.location.dayRolloverHour);
        const who = await whoAmI(tx, req.user.mid);

        const perCategory = new Map<StockCategory, number>();
        try {
          for (const item of items) {
            const l = lineOf.get(item.id)!;
            if (l.countedMilli <= 0) continue;
            const key = {
              orgId: row.orgId,
              businessId: row.businessId,
              locationId: row.locationId,
              stockItemId: item.id,
            };
            const level = await lockLevel(tx, key);
            const step = receive(level, {
              qtyMilli: l.countedMilli,
              valueMinor: l.valueMinor ?? 0,
            });
            await recordStep(tx, key, step, {
              kind: 'opening',
              occurredAt: now,
              sourceType: 'stock_count',
              sourceId: row.id,
              note: 'Opening stock',
              byName: who,
            });
            const cat = item.category as StockCategory;
            perCategory.set(cat, (perCategory.get(cat) ?? 0) + step.movement.valueMinor);
          }
        } catch (err) {
          if (err instanceof StockError) throw new AppError(err.statusCode, err.code, err.message);
          throw err;
        }

        const account = await ledger.accountsByCode(tx, row.businessId);
        const draft = openingStockEntry({
          orgId: row.orgId,
          businessId: row.businessId,
          locationId: row.locationId,
          entryDate,
          currency: place.currency as CurrencyCode,
          countId: row.id,
          locationName: place.location.name,
          amounts: [...perCategory].map(([category, valueMinor]) => ({
            accountId: account(INVENTORY_ACCOUNT[category]),
            valueMinor,
          })),
          equityAccountId: account('3000'),
        });
        if (draft) await ledger.postInTx(tx, draft);

        const [posted] = await tx
          .update(stockCounts)
          .set({ status: 'posted', postedAt: now, postedByName: who, entryDate })
          .where(eq(stockCounts.id, row.id))
          .returning();
        return toCount(tx, posted!);
      }),
  );
};
