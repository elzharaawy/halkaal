import { schema } from '@tably/db/pg';
import {
  approversSchema,
  COST_OF_SALES_ACCOUNT,
  COUNT_TOLERANCE_MINOR,
  divRoundHalfEven,
  errorResponseSchema,
  INVENTORY_ACCOUNT,
  postStockCountSchema,
  recountSchema,
  submitStockCountSchema,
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
  type Approval,
  type StockCount,
  type StockCountSummary,
  type StockMovementKind,
} from '@tably/domain';
import { countAdjustmentEntry, openingStockEntry, type StockShift } from '@tably/ledger';
import { adjustBy, setTo, StockError, type StockLevel } from '@tably/stock';
import { and, asc, count as countRows, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { assertVenue } from '../head-office';
import { AppError, forbidden, notFound } from '../errors';
import type { AuthService } from '../auth/service';
import type { LedgerService } from '../ledger/ledger-service';
import { holdBooksOpen, lockedThrough } from '../ledger/periods';
import { queueClosings, settleFullCount } from '../stock/audit';
import { placeHeldAt, salesMissing, withinDay } from '../stock/closings';
import { costingOf, quantityOnly, readCosting, valuedStep } from '../stock/costing';
import {
  lockLevel,
  NO_STOCK,
  recordStep,
  venueLevel,
  type VenueLevel,
  type VenueStep,
} from '../stock/levels';
import { applyDueMethodChanges } from '../stock/method-change';
import { chosenPlace, heldAt, venuePlaces } from '../stock/places';
import { loadCosts } from '../stock/recipes';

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
  stockPlaceLevels,
  storagePlaces,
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

/**
 * What a counted difference does to a level: a loss at the average cost, a gain at the average cost or, with nothing
 * on hand, at what the item costs elsewhere (the last supplier price), else at nothing. Without a value when the method books
 * the cost of this place another way.
 */
function differenceStep(
  valued: boolean,
  level: VenueLevel,
  deltaMilli: number,
  cost: StockLevel | null,
): VenueStep {
  if (!valued) return quantityOnly(level, deltaMilli);
  const gainValueMinor =
    cost && cost.qtyMilli > 0 && deltaMilli > 0
      ? Number(
          divRoundHalfEven(BigInt(cost.valueMinor) * BigInt(deltaMilli), BigInt(cost.qtyMilli)),
        )
      : 0;
  return valuedStep(level, (l) => adjustBy(l, deltaMilli, { gainValueMinor }));
}

export const stockCountRoutes: FastifyPluginAsyncZod<{
  db: Db;
  ledger: LedgerService;
  auth: AuthService;
}> = async (app, { db, ledger, auth }) => {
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
    if (lock && row.status === 'cancelled')
      throw conflict('This count was cancelled', 'COUNT_CANCELLED');
    return row;
  }

  const venueOfCount = async (tx: Tx, row: CountRow) => {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, row.locationId));
    if (!loc) throw notFound('Location not found');
    return loc;
  };

  /**
   * What a submitted closing is compared with: what its place held when it was submitted or, for a day that is over, at the end
   * of that day. By when things happened, so a sale the cloud hears of later counts too.
   */
  async function closingExpected(tx: Tx, row: CountRow, itemIds?: readonly string[]) {
    const at = withinDay(await venueOfCount(tx, row), row.closingDay!, row.submittedAt!);
    return placeHeldAt(tx, row.placeId!, at, itemIds);
  }

  /**
   * The active stock items a count covers: everything, or one storage area or one category; in a place other than the one
   * where deliveries arrive, what was ever there and what somebody added while counting.
   */
  async function scopeItems(tx: Tx, row: CountRow) {
    const [place] = row.placeId
      ? await tx.select().from(storagePlaces).where(eq(storagePlaces.id, row.placeId))
      : [];
    const there =
      place && !place.isReceiving
        ? sql`(exists (select 1 from ${stockPlaceLevels} h where h.place_id = ${place.id} and h.stock_item_id = ${stockItems.id})
            or exists (select 1 from ${stockCountLines} c where c.count_id = ${row.id} and c.stock_item_id = ${stockItems.id}))`
        : undefined;
    return tx
      .select()
      .from(stockItems)
      .where(
        and(
          eq(stockItems.businessId, row.businessId),
          eq(stockItems.isActive, true),
          row.scopeArea ? eq(stockItems.area, row.scopeArea) : undefined,
          row.scopeCategory ? eq(stockItems.category, row.scopeCategory) : undefined,
          there,
        ),
      )
      .orderBy(asc(stockItems.name));
  }

  async function toCount(tx: Tx, row: CountRow): Promise<StockCount> {
    const lines = await tx
      .select()
      .from(stockCountLines)
      .where(eq(stockCountLines.countId, row.id))
      .orderBy(asc(stockCountLines.countedAt), asc(stockCountLines.id));
    const items = await scopeItems(tx, row);
    const names = await placeNames(tx, row.locationId);
    // Blind count: nothing about what the system expects is shown before the count is submitted.
    const shown = row.kind === 'regular' && (row.status === 'counted' || row.status === 'posted');
    const closing = row.closingDay !== null && row.status === 'counted';
    const held = closing ? await closingExpected(tx, row) : null;
    const expected = (l: (typeof lines)[number]) =>
      held ? (held.get(l.stockItemId) ?? 0) : (l.expectedMilli ?? 0);
    let valueOf: (l: (typeof lines)[number]) => number | null = () => null;
    if (shown && row.status === 'counted') {
      // a preview at today's average cost; posting books the values it really moves
      const levels = await tx
        .select()
        .from(stockLevels)
        .where(eq(stockLevels.locationId, row.locationId));
      const levelOf = new Map(levels.map((l) => [l.stockItemId, venueLevel(l)]));
      const costOf = await loadCosts(tx, row.businessId, row.locationId);
      const costing = await readCosting(tx, row.businessId);
      const placeId = row.placeId ?? (await venuePlaces(tx, row.locationId)).receiving.id;
      valueOf = (l) =>
        differenceStep(
          costing.booksUse(placeId),
          levelOf.get(l.stockItemId) ?? NO_STOCK,
          l.countedMilli - expected(l),
          costOf(l.stockItemId),
        ).movement.valueMinor;
    } else if (shown) valueOf = (l) => l.adjustmentValueMinor;
    const out = lines.map((l) => {
      const difference = shown ? l.countedMilli - expected(l) : null;
      return {
        stockItemId: l.stockItemId,
        countedMilli: l.countedMilli,
        valueMinor: l.valueMinor,
        countedByName: l.countedByName,
        countedAt: l.countedAt.toISOString(),
        expectedMilli: shown ? expected(l) : null,
        differenceMilli: difference,
        differenceValueMinor: shown ? (valueOf(l) ?? 0) : null,
      };
    });
    let review: StockCount['review'] = null;
    if (shown) {
      const values = out.map((l) => l.differenceValueMinor ?? 0);
      const lossMinor = -values.filter((v) => v < 0).reduce((s, v) => s + v, 0);
      const gainMinor = values.filter((v) => v > 0).reduce((s, v) => s + v, 0);
      const netMinor = gainMinor - lossMinor;
      const different = out.filter((l) => l.differenceMilli !== 0).length;
      review = {
        matched: out.length - different,
        different,
        lossMinor,
        gainMinor,
        netMinor,
        toleranceMinor: COUNT_TOLERANCE_MINOR,
        needsApproval: -netMinor > COUNT_TOLERANCE_MINOR,
        countedBy: [...new Set(lines.map((l) => l.countedByName).filter((n) => n !== null))],
      };
    }
    return {
      ...summaryOf(
        row,
        lines.length,
        row.kind === 'regular'
          ? lines.reduce((s, l) => s + (l.adjustmentValueMinor ?? 0), 0)
          : lines.reduce((s, l) => s + (l.valueMinor ?? 0), 0),
        names,
      ),
      lines: out,
      itemIds: items.map((i) => i.id),
      review,
      salesMissing: closing ? await salesMissing(tx, await venueOfCount(tx, row)) : null,
    };
  }

  const placeNames = async (tx: Tx, locationId: string) =>
    new Map(
      (await tx.select().from(storagePlaces).where(eq(storagePlaces.locationId, locationId))).map(
        (p) => [p.id, p.name],
      ),
    );

  const summaryOf = (
    row: CountRow,
    lineCount: number,
    totalValueMinor: number,
    names: ReadonlyMap<string, string>,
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
    placeId: row.placeId,
    placeName: row.placeId ? (names.get(row.placeId) ?? null) : null,
    scopeArea: row.scopeArea,
    scopeCategory: row.scopeCategory as StockCategory | null,
    submittedByName: row.submittedByName,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    approvedByName: row.approvedByName,
    closingDay: row.closingDay,
    salesMayBeMissing: row.salesMayBeMissing,
    cancelledByName: row.cancelledByName,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    lineCount,
    totalValueMinor,
  });

  // ─── what a location holds ─────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/stock-levels',
    {
      preHandler: viewOrCount,
      config: { feature: 'inventory' },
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
        const held = await tx
          .select()
          .from(stockPlaceLevels)
          .where(eq(stockPlaceLevels.locationId, req.params.locationId));
        const heldOf = new Map<string, { placeId: string; qtyMilli: number }[]>();
        for (const h of held)
          heldOf.set(h.stockItemId, [
            ...(heldOf.get(h.stockItemId) ?? []),
            { placeId: h.placeId, qtyMilli: h.qtyMilli },
          ]);
        const [counted] = await tx
          .select({ n: countRows() })
          .from(stockCounts)
          .where(
            and(
              eq(stockCounts.locationId, req.params.locationId),
              eq(stockCounts.kind, 'first'),
              eq(stockCounts.status, 'posted'),
            ),
          );
        return {
          locationId: req.params.locationId,
          counted: (counted?.n ?? 0) > 0,
          levels: rows.map((r) => ({
            stockItemId: r.stockItemId,
            qtyMilli: r.qtyMilli,
            valueMinor: r.valueMinor,
            valuedMilli: r.valuedMilli ?? r.qtyMilli,
            places: heldOf.get(r.stockItemId) ?? [],
          })),
        };
      }),
  );

  app.get(
    '/locations/:locationId/stock-items/:itemId/movements',
    {
      preHandler: view,
      config: { feature: 'inventory' },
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
        const names = await placeNames(tx, req.params.locationId);
        return {
          stockItemId: req.params.itemId,
          locationId: req.params.locationId,
          movements: rows.map((m) => ({
            id: m.id,
            placeId: m.placeId,
            placeName: names.get(m.placeId) ?? 'Place',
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
      config: { feature: 'inventory' },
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
            value: sql<string>`coalesce(sum(coalesce(${stockCountLines.valueMinor}, ${stockCountLines.adjustmentValueMinor})), 0)`,
          })
          .from(stockCountLines)
          .innerJoin(stockCounts, eq(stockCounts.id, stockCountLines.countId))
          .where(eq(stockCounts.locationId, req.params.locationId))
          .groupBy(stockCountLines.countId);
        const byCount = new Map(totals.map((t) => [t.countId, t]));
        const names = await placeNames(tx, req.params.locationId);
        return {
          counts: rows.map((r) =>
            summaryOf(
              r,
              Number(byCount.get(r.id)?.lines ?? 0),
              Number(byCount.get(r.id)?.value ?? 0),
              names,
            ),
          ),
        };
      }),
  );

  app.post(
    '/locations/:locationId/stock-counts',
    {
      preHandler: count,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Start the first count (opening stock) or a regular count of a location; answers the one in progress if there is one',
        security: bearer,
        params: locationParam,
        body: startStockCountSchema,
        response: { 200: stockCountSchema, 201: stockCountSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { created, result } = await withTenant(db, req.user.org, async (tx) => {
        const loc = await locationOf(tx, req, req.params.locationId);
        await assertVenue(tx, loc.id);
        const existing = await tx
          .select()
          .from(stockCounts)
          .where(and(eq(stockCounts.locationId, loc.id), eq(stockCounts.kind, req.body.kind)));
        const body = req.body;
        if (body.kind === 'regular') {
          const [first] = await tx
            .select({ id: stockCounts.id })
            .from(stockCounts)
            .where(
              and(
                eq(stockCounts.locationId, loc.id),
                eq(stockCounts.kind, 'first'),
                eq(stockCounts.status, 'posted'),
              ),
            );
          if (!first)
            throw conflict(
              `${loc.name} has no stock yet: post its first count first`,
              'INVENTORY_NOT_LIVE',
            );
        }
        if (body.kind === 'first' && existing.some((c) => c.status === 'posted'))
          throw conflict(
            'This location already has its opening stock. Use a regular count from now on.',
            'FIRST_COUNT_DONE',
          );
        const placeId =
          body.kind === 'regular' ? (await chosenPlace(tx, loc.id, body.placeId)).id : null;
        const open = existing.find(
          (c) => (c.status === 'open' || c.status === 'counted') && c.placeId === placeId,
        );
        if (open?.closingDay)
          throw conflict(
            `The closing of ${open.closingDay} of this place is in progress: finish or cancel it first`,
            'COUNT_OPEN',
          );
        if (open) return { created: false, result: await toCount(tx, open) };
        try {
          const row = await tx.transaction(async (sp) => {
            const [r] = await sp
              .insert(stockCounts)
              .values({
                orgId: req.user.org,
                businessId: loc.businessId,
                locationId: loc.id,
                placeId,
                kind: body.kind,
                status: 'open',
                startedByName: await whoAmI(sp, req.user.mid),
                scopeArea: body.kind === 'regular' ? (body.area ?? null) : null,
                scopeCategory: body.kind === 'regular' ? (body.category ?? null) : null,
              })
              .returning();
            return r!;
          });
          return { created: true, result: await toCount(tx, row) };
        } catch (err) {
          if (isUniqueViolation(err))
            throw conflict('A count of this place is already in progress', 'COUNT_OPEN');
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
      config: { feature: 'inventory' },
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
      config: { feature: 'inventory' },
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
        if (row.status === 'counted')
          throw conflict(
            'This count is submitted: recount items to change them',
            'COUNT_SUBMITTED',
          );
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
            // a regular count is valued by the books, never by hand
            valueMinor: row.kind === 'first' ? (l.valueMinor ?? null) : null,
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
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          "Post a count. First count: the location's stock becomes exactly what was counted; the books get the difference from what was there before (more: 3900 opening balance equity, less: cost of sales). Regular count (submitted): the differences are booked, losses to waste and spoilage; a net loss over the tolerance needs inventory:manage or a manager's PIN",
        security: bearer,
        params: idParam,
        body: postStockCountSchema.nullish(),
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) => {
      let closed: string | null = null;
      const out = await withTenant(db, req.user.org, async (tx) => {
        const row = await countOf(tx, req, req.params.id, true);
        if (row.status === 'posted') throw conflict('This count is already posted', 'COUNT_POSTED');
        if (row.closingDay) closed = row.businessId;
        if (row.kind === 'regular') return postRegular(tx, req, row, req.body ?? {});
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

        const costing = await costingOf(tx, row.businessId);
        const { all: places, receiving } = await venuePlaces(tx, row.locationId);
        const changes: { category: StockCategory; valueMinor: number }[] = [];
        try {
          // in item id order, like every other writer, so two writers never lock levels in opposite orders
          for (const item of [...items].sort((a, b) => (a.id < b.id ? -1 : 1))) {
            const l = lineOf.get(item.id)!;
            const key = {
              orgId: row.orgId,
              businessId: row.businessId,
              locationId: row.locationId,
              stockItemId: item.id,
            };
            const level = await lockLevel(tx, key);
            const step = valuedStep(level, (v) =>
              setTo(v, {
                qtyMilli: l.countedMilli,
                valueMinor: l.countedMilli > 0 ? (l.valueMinor ?? 0) : 0,
              }),
            );
            const { valueMinor } = step.movement;
            // The count is of the whole venue and goes to the place where deliveries arrive; what a delivery put in
            // another place before is counted there too, so that place is set to zero.
            let qtyMilli = l.countedMilli - level.qtyMilli;
            let { valuedMilli } = step.movement;
            const info = {
              kind: 'opening' as const,
              occurredAt: now,
              sourceType: 'stock_count',
              sourceId: row.id,
              note: 'Opening stock',
              byName: who,
            };
            for (const p of places) {
              const held = p.isReceiving ? 0 : await heldAt(tx, p.id, item.id);
              if (held === 0) continue;
              const valued = costing.valued(p.id) ? held : 0;
              const empty = {
                level: {
                  ...level,
                  qtyMilli: level.qtyMilli - held,
                  valuedMilli: level.valuedMilli - valued,
                },
                movement: { qtyMilli: -held, valuedMilli: -valued, valueMinor: 0 },
              };
              await recordStep(tx, { ...key, placeId: p.id }, empty, info);
              qtyMilli += held;
              valuedMilli += valued;
            }
            // what was delivered is what is there
            if (qtyMilli === 0 && valuedMilli === 0 && valueMinor === 0) continue;
            await recordStep(
              tx,
              { ...key, placeId: receiving.id },
              {
                level: { ...step.level, qtyMilli: l.countedMilli },
                movement: { qtyMilli, valuedMilli, valueMinor },
              },
              info,
            );
            changes.push({ category: item.category as StockCategory, valueMinor });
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
          amounts: changes.map(({ category, valueMinor }) => ({
            accountId: account(INVENTORY_ACCOUNT[category]),
            usedAccountId: account(COST_OF_SALES_ACCOUNT[category]),
            valueMinor,
          })),
          equityAccountId: await ledger.openingEquity(tx, row.businessId),
        });
        if (draft) await ledger.postInTx(tx, draft);

        const [posted] = await tx
          .update(stockCounts)
          .set({ status: 'posted', postedAt: now, postedByName: who, entryDate })
          .where(eq(stockCounts.id, row.id))
          .returning();
        return toCount(tx, posted!);
      });
      // it may be the last one a change of the inventory method waited for; if not now, the job does it
      if (closed) {
        const { errors } = await applyDueMethodChanges(db, ledger, { businessId: closed });
        if (errors.length) req.log.warn({ errors }, 'a change of the inventory method failed');
      }
      return out;
    },
  );

  // ─── regular counts (slice 7) ──────────────────────────────────────────────

  /** Someone who may approve: the caller with inventory:manage, else a manager's PIN at the count's location. */
  async function approverName(
    tx: Tx,
    req: FastifyRequest,
    row: CountRow,
    approval: Approval | undefined,
    what: string,
  ): Promise<string> {
    if (req.user.perms.includes('inventory:manage')) return whoAmI(tx, req.user.mid);
    if (!approval)
      throw new AppError(403, 'APPROVAL_REQUIRED', `${what} needs a manager's approval`);
    const ok = await auth.approve(
      { orgId: row.orgId, businessId: row.businessId, locationId: row.locationId },
      approval.membershipId,
      approval.pin,
      'inventory:manage',
    );
    return ok.displayName;
  }

  async function postRegular(
    tx: Tx,
    req: FastifyRequest,
    row: CountRow,
    { approval, salesMayBeMissing }: { approval?: Approval; salesMayBeMissing?: boolean },
  ): Promise<StockCount> {
    if (row.status !== 'counted')
      throw conflict('Submit the count before posting it', 'NOT_SUBMITTED');
    const [place] = await tx
      .select({ location: locations, currency: businesses.currency })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, row.locationId));
    if (!place) throw notFound('Location not found');
    const lines = await tx
      .select()
      .from(stockCountLines)
      .where(eq(stockCountLines.countId, row.id))
      .orderBy(asc(stockCountLines.stockItemId));
    const itemIds = lines.map((l) => l.stockItemId);
    const items = itemIds.length
      ? await tx.select().from(stockItems).where(inArray(stockItems.id, itemIds))
      : [];
    const itemOf = new Map(items.map((i) => [i.id, i]));
    const costing = await costingOf(tx, row.businessId);
    // the last closing of a day makes it a full count: they are posted one after the other
    if (row.closingDay) await queueClosings(tx, row.locationId);
    const costOf = await loadCosts(tx, row.businessId, row.locationId);
    const account = await ledger.accountsByCode(tx, row.businessId);
    const who = await whoAmI(tx, req.user.mid);
    const now = new Date();
    const entryDate =
      row.closingDay ?? tradingDay(now, place.location.timezone, place.location.dayRolloverHour);
    let missing = false;
    if (row.closingDay) {
      // Somebody chose this day: a locked month refuses it, also when nothing has a value and no entry is made.
      await holdBooksOpen(tx, row.businessId);
      const locked = await lockedThrough(tx, row.businessId);
      if (locked && row.closingDay <= locked)
        throw conflict(
          `The books are locked up to ${locked}. Unlock the month first, or cancel this closing.`,
          'PERIOD_LOCKED',
        );
      missing = (await salesMissing(tx, place.location)) !== null;
      if (missing && !salesMayBeMissing)
        throw conflict(
          "Sales of this day may be missing: the venue's Relay has not sent everything",
          'SALES_MISSING',
        );
    }
    /** When the difference is on record: a closing's never after its day. */
    const occurredAt = row.closingDay ? withinDay(place.location, row.closingDay, now) : now;

    const placeId = row.placeId ?? (await venuePlaces(tx, row.locationId)).receiving.id;
    const shifts: StockShift[] = [];
    let net = 0;
    try {
      // in item id order, like every other writer, so two writers never lock levels in opposite orders
      for (const l of lines) {
        const key = {
          orgId: row.orgId,
          businessId: row.businessId,
          locationId: row.locationId,
          stockItemId: l.stockItemId,
        };
        const level = await lockLevel(tx, key);
        // a closing is compared again now: sales may have arrived since it was submitted
        const expected = row.closingDay
          ? ((await closingExpected(tx, row, [l.stockItemId])).get(l.stockItemId) ?? 0)
          : (l.expectedMilli ?? 0);
        const delta = l.countedMilli - expected;
        let value = 0;
        if (delta !== 0) {
          const step = differenceStep(
            costing.booksUse(placeId),
            level,
            delta,
            costOf(l.stockItemId),
          );
          await recordStep(tx, { ...key, placeId }, step, {
            kind: delta > 0 ? 'count_gain' : 'count_loss',
            occurredAt,
            sourceType: 'stock_count',
            sourceId: row.id,
            note: row.closingDay ? 'Daily closing' : 'Stock count',
            byName: who,
          });
          value = step.movement.valueMinor;
          const cat = itemOf.get(l.stockItemId)!.category as StockCategory;
          shifts.push({
            expenseAccountId: account('5100'),
            inventoryAccountId: account(INVENTORY_ACCOUNT[cat]),
            valueMinor: -value,
          });
        }
        net += value;
        await tx
          .update(stockCountLines)
          .set({ adjustmentValueMinor: value, expectedMilli: expected })
          .where(eq(stockCountLines.id, l.id));
      }
    } catch (err) {
      if (err instanceof StockError) throw new AppError(err.statusCode, err.code, err.message);
      throw err;
    }
    // A loss over the tolerance needs a manager (decision 8), checked on the values really booked.
    let approvedByName: string | null = null;
    if (-net > COUNT_TOLERANCE_MINOR)
      approvedByName = await approverName(tx, req, row, approval, 'A loss over the tolerance');

    const draft = countAdjustmentEntry({
      orgId: row.orgId,
      businessId: row.businessId,
      locationId: row.locationId,
      entryDate,
      currency: place.currency as CurrencyCode,
      countId: row.id,
      label: `${entryDate} at ${place.location.name}${row.closingDay ? ', daily closing' : ''}`,
      shifts,
    });
    if (draft) await ledger.postInTx(tx, draft);
    const [posted] = await tx
      .update(stockCounts)
      .set({
        status: 'posted',
        postedAt: now,
        postedByName: who,
        entryDate,
        approvedByName,
        salesMayBeMissing: missing,
      })
      .where(eq(stockCounts.id, row.id))
      .returning();
    if (row.closingDay)
      await settleFullCount(tx, ledger, costing, place.location, place.currency, {
        id: row.id,
        day: row.closingDay,
        byName: who,
      });
    return toCount(tx, posted!);
  }

  app.post(
    '/stock-counts/:id/submit',
    {
      preHandler: count,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Submit a regular count: what the system expects is fixed now and shown with the differences',
        security: bearer,
        params: idParam,
        body: submitStockCountSchema,
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await countOf(tx, req, req.params.id, true);
        if (row.kind !== 'regular')
          throw conflict('Only a regular count is submitted', 'NOT_A_REGULAR_COUNT');
        if (row.status !== 'open')
          throw conflict('This count is already submitted', 'COUNT_SUBMITTED');
        const items = await scopeItems(tx, row);
        const lines = await tx
          .select()
          .from(stockCountLines)
          .where(eq(stockCountLines.countId, row.id));
        const counted = new Set(lines.map((l) => l.stockItemId));
        const missing = items.filter((i) => !counted.has(i.id));
        if (missing.length > 0 && !req.body.blankAsZero)
          throw new AppError(
            409,
            'UNCOUNTED_ITEMS',
            `${missing.length} stock item${missing.length === 1 ? ' is' : 's are'} not counted yet`,
            { count: missing.length, names: missing.slice(0, 10).map((i) => i.name) },
          );
        const who = await whoAmI(tx, req.user.mid);
        const now = new Date();
        if (missing.length > 0)
          await tx.insert(stockCountLines).values(
            missing.map((i) => ({
              orgId: row.orgId,
              countId: row.id,
              stockItemId: i.id,
              countedMilli: 0,
              countedAt: now,
              countedByName: who,
            })),
          );
        // What the place holds by the system right now is what the count is compared with.
        const placeId = row.placeId ?? (await venuePlaces(tx, row.locationId)).receiving.id;
        const levels = await tx
          .select()
          .from(stockPlaceLevels)
          .where(eq(stockPlaceLevels.placeId, placeId));
        const levelOf = row.closingDay
          ? await closingExpected(tx, { ...row, submittedAt: now })
          : new Map(levels.map((l) => [l.stockItemId, l.qtyMilli]));
        const all = await tx
          .select()
          .from(stockCountLines)
          .where(eq(stockCountLines.countId, row.id));
        for (const l of all)
          await tx
            .update(stockCountLines)
            .set({ expectedMilli: levelOf.get(l.stockItemId) ?? 0 })
            .where(eq(stockCountLines.id, l.id));
        const [submitted] = await tx
          .update(stockCounts)
          .set({ status: 'counted', submittedAt: now, submittedByName: who })
          .where(eq(stockCounts.id, row.id))
          .returning();
        return toCount(tx, submitted!);
      }),
  );

  app.post(
    '/stock-counts/:id/recount',
    {
      preHandler: count,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Count some items of a submitted count again: their counts are cleared and the count is blind again (needs inventory:manage or approval)',
        security: bearer,
        params: idParam,
        body: recountSchema,
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await countOf(tx, req, req.params.id, true);
        if (row.kind !== 'regular' || row.status !== 'counted')
          throw conflict('Only a submitted regular count can be recounted', 'NOT_SUBMITTED');
        // whoever recounts has seen what is expected: a manager decides it (like a cash recount)
        await approverName(tx, req, row, req.body.approval, 'A recount');
        await tx
          .delete(stockCountLines)
          .where(
            and(
              eq(stockCountLines.countId, row.id),
              inArray(stockCountLines.stockItemId, req.body.stockItemIds),
            ),
          );
        await tx
          .update(stockCountLines)
          .set({ expectedMilli: null })
          .where(eq(stockCountLines.countId, row.id));
        const [open] = await tx
          .update(stockCounts)
          .set({ status: 'open', submittedAt: null, submittedByName: null })
          .where(eq(stockCounts.id, row.id))
          .returning();
        return toCount(tx, open!);
      }),
  );

  app.post(
    '/stock-counts/:id/cancel',
    {
      preHandler: count,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Cancel a regular count that is not posted (inventory:manage once it is submitted); it is kept, and books nothing',
        security: bearer,
        params: idParam,
        response: { 200: stockCountSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const seen = await countOf(tx, req, req.params.id);
        if (seen.status === 'cancelled') return toCount(tx, seen);
        const row = await countOf(tx, req, req.params.id, true);
        if (row.kind !== 'regular')
          throw conflict('Opening stock is counted, not cancelled', 'NOT_A_REGULAR_COUNT');
        if (row.status === 'posted') throw conflict('This count is already posted', 'COUNT_POSTED');
        // what is expected has been seen: somebody else decides, like a recount
        if (row.status === 'counted' && !req.user.perms.includes('inventory:manage'))
          throw forbidden(
            'Cancelling a submitted count needs inventory:manage',
            'MISSING_PERMISSION',
          );
        const [gone] = await tx
          .update(stockCounts)
          .set({
            status: 'cancelled',
            cancelledAt: new Date(),
            cancelledByName: await whoAmI(tx, req.user.mid),
          })
          .where(eq(stockCounts.id, row.id))
          .returning();
        return toCount(tx, gone!);
      }),
  );

  app.get(
    '/stock-counts/:id/approvers',
    {
      preHandler: viewOrCount,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Staff who can approve this count with their PIN (inventory:manage at its location)',
        security: bearer,
        params: idParam,
        response: { 200: approversSchema, ...errors },
      },
    },
    async (req) => {
      const row = await withTenant(db, req.user.org, (tx) => countOf(tx, req, req.params.id));
      const staff = await auth.approversFor(
        { orgId: row.orgId, businessId: row.businessId, locationId: row.locationId },
        'inventory:manage',
      );
      return {
        approvers: staff.map((s) => ({ membershipId: s.membershipId, name: s.displayName })),
      };
    },
  );
};
