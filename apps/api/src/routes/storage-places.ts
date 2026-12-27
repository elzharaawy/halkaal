import { schema } from '@tably/db/pg';
import {
  COST_OF_SALES_ACCOUNT,
  errorResponseSchema,
  INVENTORY_ACCOUNT,
  MAX_STORAGE_PLACES,
  placeMoveInputSchema,
  placeMoveSchema,
  placeMovesSchema,
  splitValueByPlace,
  stationPlaceInputSchema,
  STORAGE_PLACE_KIND_LABEL,
  storagePlaceInputSchema,
  storagePlacesSchema,
  storagePlaceUpdateSchema,
  tradingDay,
  uuidSchema,
  type CurrencyCode,
  type PlaceMove,
  type StockBaseUnit,
  type StockCategory,
  type StoragePlaceChangeKind,
  type StoragePlaceKind,
  type StoragePlaces,
} from '@tably/domain';
import {
  stockCostEntry,
  stockSaleEntry,
  type StockOutAmount,
  type StockShift,
} from '@tably/ledger';
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { assertVenue } from '../head-office';
import type { LedgerService } from '../ledger/ledger-service';
import { nameOf } from '../stock/categories';
import { costingOf, quantityOnly, readCosting, stockIn, wasteFrom } from '../stock/costing';
import { inventoryLiveSince } from '../stock/deduct';
import { lockLevel, recordStep } from '../stock/levels';
import { assertHeld, chosenPlace, venuePlaces, type PlaceRow } from '../stock/places';

const {
  businesses,
  kitchenStations,
  locations,
  stationPlaces,
  stockCounts,
  stockItems,
  stockLevels,
  stockPlaceLevels,
  stockPlaceMoveLines,
  stockPlaceMoves,
  storagePlaceChanges,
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
const CHANGES_SHOWN = 50;
const MOVES_SHOWN = 200;

const nameTaken = (name: string) =>
  conflict(`There is already a place called ${name} at this location`, 'PLACE_EXISTS');

/**
 * With Simple, a kitchen's stock is cost already and a store's is not: a place with stock keeps its kind, and deliveries go on
 * arriving in a store.
 */
async function assertSimple(
  tx: Tx,
  all: readonly PlaceRow[],
  place: PlaceRow,
  b: z.infer<typeof storagePlaceUpdateSchema>,
) {
  const kind = b.kind ?? place.kind;
  if (kind !== place.kind) {
    const [holds] = await tx
      .select({ id: stockPlaceLevels.stockItemId })
      .from(stockPlaceLevels)
      .where(and(eq(stockPlaceLevels.placeId, place.id), ne(stockPlaceLevels.qtyMilli, 0)))
      .limit(1);
    if (holds)
      throw conflict(
        `${place.name} holds stock: with the Simple method, move it out before changing what kind of place it is`,
        'PLACE_HAS_STOCK',
      );
  }
  const receiving = b.isReceiving ? place : all.find((p) => p.isReceiving);
  if (kind === 'kitchen' && receiving?.id === place.id)
    throw conflict(
      'With the Simple method deliveries arrive in a store, not in a kitchen',
      'PLACES_NOT_READY',
    );
}

/** The places of a venue, what each holds and who changed them. */
export async function loadStoragePlaces(tx: Tx, loc: LocationRow): Promise<StoragePlaces> {
  const { all } = await venuePlaces(tx, loc.id);
  const held = await tx
    .select()
    .from(stockPlaceLevels)
    .where(eq(stockPlaceLevels.locationId, loc.id));
  const levels = await tx.select().from(stockLevels).where(eq(stockLevels.locationId, loc.id));
  const costing = await readCosting(tx, loc.businessId);
  const byItem = new Map<string, typeof held>();
  for (const h of held) byItem.set(h.stockItemId, [...(byItem.get(h.stockItemId) ?? []), h]);
  const value = new Map<string, number>();
  for (const l of levels)
    for (const [placeId, v] of splitValueByPlace(
      l.valueMinor,
      // a kitchen that Simple booked as cost has none
      (byItem.get(l.stockItemId) ?? []).filter((h) => costing.valued(h.placeId)),
    ))
      value.set(placeId, (value.get(placeId) ?? 0) + v);
  const stations = await tx
    .select({ id: kitchenStations.id, name: kitchenStations.name, placeId: stationPlaces.placeId })
    .from(kitchenStations)
    .leftJoin(
      stationPlaces,
      and(eq(stationPlaces.stationId, kitchenStations.id), eq(stationPlaces.locationId, loc.id)),
    )
    .where(and(eq(kitchenStations.businessId, loc.businessId), eq(kitchenStations.isActive, true)))
    .orderBy(asc(kitchenStations.sortOrder), asc(kitchenStations.name));
  const changes = await tx
    .select()
    .from(storagePlaceChanges)
    .where(eq(storagePlaceChanges.locationId, loc.id))
    .orderBy(desc(storagePlaceChanges.createdAt), desc(storagePlaceChanges.id))
    .limit(CHANGES_SHOWN);
  return {
    locationId: loc.id,
    places: all.map((p) => {
      const here = held.filter((h) => h.placeId === p.id);
      return {
        id: p.id,
        name: p.name,
        kind: p.kind as StoragePlaceKind,
        isActive: p.isActive,
        isReceiving: p.isReceiving,
        isSalesDefault: p.isSalesDefault,
        items: here.filter((h) => h.qtyMilli > 0).length,
        below: here.filter((h) => h.qtyMilli < 0).length,
        valueMinor: value.get(p.id) ?? 0,
      };
    }),
    stations,
    stockValueMinor: levels.reduce((s, l) => s + l.valueMinor, 0),
    changes: changes.map((c) => ({
      id: c.id,
      kind: c.kind as StoragePlaceChangeKind,
      before: c.before,
      after: c.after,
      station: c.station,
      byName: c.byName,
      at: c.createdAt.toISOString(),
    })),
  };
}

type LocationRow = typeof locations.$inferSelect;

async function moveDtos(
  tx: Tx,
  rows: (typeof stockPlaceMoves.$inferSelect)[],
): Promise<PlaceMove[]> {
  if (rows.length === 0) return [];
  const lines = await tx
    .select({
      moveId: stockPlaceMoveLines.moveId,
      stockItemId: stockItems.id,
      name: stockItems.name,
      baseUnit: stockItems.baseUnit,
      qtyMilli: stockPlaceMoveLines.qtyMilli,
    })
    .from(stockPlaceMoveLines)
    .innerJoin(stockItems, eq(stockItems.id, stockPlaceMoveLines.stockItemId))
    .where(
      inArray(
        stockPlaceMoveLines.moveId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(stockPlaceMoveLines.lineNo));
  const names = await tx
    .select({ id: storagePlaces.id, name: storagePlaces.name })
    .from(storagePlaces)
    .where(
      inArray(storagePlaces.id, [...new Set(rows.flatMap((r) => [r.fromPlaceId, r.toPlaceId]))]),
    );
  const nameOfPlace = new Map(names.map((n) => [n.id, n.name]));
  return rows.map((r) => ({
    id: r.id,
    fromPlaceId: r.fromPlaceId,
    fromPlaceName: nameOfPlace.get(r.fromPlaceId)!,
    toPlaceId: r.toPlaceId,
    toPlaceName: nameOfPlace.get(r.toPlaceId)!,
    note: r.note,
    byName: r.byName,
    occurredAt: r.occurredAt.toISOString(),
    lines: lines
      .filter((l) => l.moveId === r.id)
      .map((l) => ({
        stockItemId: l.stockItemId,
        name: l.name,
        baseUnit: l.baseUnit as StockBaseUnit,
        qtyMilli: l.qtyMilli,
      })),
  }));
}

/** Storage places inside a venue, which station takes from which, and stock carried between them (docs/phase-8-plan.md §6). */
export const storagePlaceRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('inventory:view');
  const change = app.requirePermission('inventory:places');
  const receivePerm = app.requirePermission('inventory:receive');
  const viewOrCount = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!req.user.perms.includes('inventory:view') && !req.user.perms.includes('inventory:count'))
      throw forbidden('Missing permission inventory:view', 'MISSING_PERMISSION');
  };

  async function venueOf(tx: Tx, c: AccessClaims, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(c, loc);
    await assertVenue(tx, loc.id);
    return loc;
  }

  /** Every place of the venue held, in one order: changes to them wait for each other. */
  const holdAll = (tx: Tx, locationId: string) =>
    tx
      .select()
      .from(storagePlaces)
      .where(eq(storagePlaces.locationId, locationId))
      .orderBy(asc(storagePlaces.id))
      .for('update');

  async function record(
    tx: Tx,
    c: AccessClaims,
    loc: LocationRow,
    what: {
      kind: StoragePlaceChangeKind;
      placeId: string | null;
      before?: string | null;
      after?: string | null;
      station?: string;
    },
  ) {
    await tx.insert(storagePlaceChanges).values({
      orgId: loc.orgId,
      businessId: loc.businessId,
      locationId: loc.id,
      ...what,
      byName: await nameOf(tx, c),
      byMembershipId: c.mid,
    });
  }

  async function assertUnused(tx: Tx, place: PlaceRow) {
    const inUse = (why: string) => conflict(`${place.name} ${why}`, 'PLACE_IN_USE');
    if (place.isReceiving) throw inUse('is where deliveries arrive: choose another place first');
    if (place.isSalesDefault)
      throw inUse('is where sales without a station take from: choose another place first');
    const [station] = await tx
      .select({ name: kitchenStations.name })
      .from(stationPlaces)
      .innerJoin(kitchenStations, eq(kitchenStations.id, stationPlaces.stationId))
      .where(and(eq(stationPlaces.placeId, place.id), eq(kitchenStations.isActive, true)))
      .limit(1);
    if (station) throw inUse(`is the place of station ${station.name}: change that first`);
    const [held] = await tx
      .select({ name: stockItems.name })
      .from(stockPlaceLevels)
      .innerJoin(stockItems, eq(stockItems.id, stockPlaceLevels.stockItemId))
      .where(and(eq(stockPlaceLevels.placeId, place.id), ne(stockPlaceLevels.qtyMilli, 0)))
      .limit(1);
    if (held) throw inUse(`still holds stock (${held.name}): move or count it first`);
    const [counting] = await tx
      .select({ id: stockCounts.id })
      .from(stockCounts)
      .where(
        and(eq(stockCounts.placeId, place.id), inArray(stockCounts.status, ['open', 'counted'])),
      )
      .limit(1);
    if (counting) throw inUse('is being counted: post that count first');
  }

  app.get(
    '/locations/:locationId/storage-places',
    {
      preHandler: viewOrCount,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'The storage places of a venue: what each holds, its kitchen stations, and who changed them',
        security: bearer,
        params: locationParam,
        response: { 200: storagePlacesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        loadStoragePlaces(tx, await venueOf(tx, req.user, req.params.locationId)),
      ),
  );

  app.post(
    '/locations/:locationId/storage-places',
    {
      preHandler: change,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Add a storage place (409 PLACE_EXISTS for a name in use, whatever its case)',
        security: bearer,
        params: locationParam,
        body: storagePlaceInputSchema,
        response: { 201: storagePlacesSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const loc = await venueOf(tx, req.user, req.params.locationId);
        const there = await holdAll(tx, loc.id);
        const { name, kind } = req.body;
        const same = there.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (same)
          throw same.isActive
            ? nameTaken(same.name)
            : conflict(`${same.name} is archived: restore it instead`, 'PLACE_ARCHIVED');
        if (there.filter((p) => p.isActive).length >= MAX_STORAGE_PLACES)
          throw conflict(`A location has at most ${MAX_STORAGE_PLACES} places`, 'TOO_MANY_PLACES');
        const [row] = await tx
          .insert(storagePlaces)
          .values({ orgId: loc.orgId, businessId: loc.businessId, locationId: loc.id, name, kind })
          .returning();
        await record(tx, req.user, loc, { kind: 'added', placeId: row!.id, after: name });
        return loadStoragePlaces(tx, loc);
      });
      return reply.code(201).send(out);
    },
  );

  app.patch(
    '/storage-places/:id',
    {
      preHandler: change,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Rename a place, change its kind, archive (409 PLACE_IN_USE) or restore it, or make deliveries or sales without a station use it',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: storagePlaceUpdateSchema,
        response: { 200: storagePlacesSchema, ...errors },
      },
    },
    async (req) => {
      const b = req.body;
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const [found] = await tx
            .select()
            .from(storagePlaces)
            .where(eq(storagePlaces.id, req.params.id));
          if (!found) throw notFound('Storage place not found');
          const loc = await venueOf(tx, req.user, found.locationId);
          const costing = await costingOf(tx, loc.businessId);
          const all = await holdAll(tx, loc.id);
          const place = all.find((p) => p.id === found.id)!;
          if (costing.method === 'simple') await assertSimple(tx, all, place, b);
          const set = (id: string, values: Partial<PlaceRow>) =>
            tx
              .update(storagePlaces)
              .set({ ...values, updatedAt: new Date() })
              .where(eq(storagePlaces.id, id));
          if (b.name !== undefined && b.name !== place.name) {
            await set(place.id, { name: b.name });
            await record(tx, req.user, loc, {
              kind: 'renamed',
              placeId: place.id,
              before: place.name,
              after: b.name,
            });
            place.name = b.name;
          }
          if (b.kind !== undefined && b.kind !== place.kind) {
            const label = (k: string) =>
              STORAGE_PLACE_KIND_LABEL[k as StoragePlaceKind].toLowerCase();
            await set(place.id, { kind: b.kind });
            await record(tx, req.user, loc, {
              kind: 'kind_changed',
              placeId: place.id,
              before: place.kind,
              after: `${place.name} is a ${label(b.kind)} now (before: a ${label(place.kind)})`,
            });
            place.kind = b.kind;
          }
          if (b.isActive === true && !place.isActive) {
            await set(place.id, { isActive: true });
            await record(tx, req.user, loc, {
              kind: 'restored',
              placeId: place.id,
              after: place.name,
            });
            place.isActive = true;
          }
          for (const [mark, kind] of [
            ['isReceiving', 'receiving_set'],
            ['isSalesDefault', 'sales_set'],
          ] as const) {
            if (!b[mark] || place[mark]) continue;
            if (!place.isActive || b.isActive === false)
              throw conflict(`${place.name} is archived: choose another place`, 'PLACE_ARCHIVED');
            const had = all.find((p) => p[mark])!;
            await set(had.id, { [mark]: false });
            await set(place.id, { [mark]: true });
            await record(tx, req.user, loc, {
              kind,
              placeId: place.id,
              before: had.name,
              after: place.name,
            });
            had[mark] = false;
            place[mark] = true;
          }
          if (b.isActive === false && place.isActive) {
            await assertUnused(tx, place);
            // Archived stations may still point here: back in use, they start from the usual place.
            await tx.delete(stationPlaces).where(eq(stationPlaces.placeId, place.id));
            await set(place.id, { isActive: false });
            await record(tx, req.user, loc, {
              kind: 'archived',
              placeId: place.id,
              before: place.name,
            });
          }
          return loadStoragePlaces(tx, loc);
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken(b.name!);
        throw err;
      }
    },
  );

  app.put(
    '/locations/:locationId/station-places',
    {
      preHandler: change,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Say which place a kitchen station takes its ingredients from at this venue (null: the usual one)',
        security: bearer,
        params: locationParam,
        body: stationPlaceInputSchema,
        response: { 200: storagePlacesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueOf(tx, req.user, req.params.locationId);
        const all = await holdAll(tx, loc.id);
        const { stationId, placeId } = req.body;
        const [station] = await tx
          .select()
          .from(kitchenStations)
          .where(
            and(eq(kitchenStations.id, stationId), eq(kitchenStations.businessId, loc.businessId)),
          );
        if (!station)
          throw new AppError(400, 'INVALID_REFERENCE', 'Unknown kitchen station for this business');
        const place = placeId ? await chosenPlace(tx, loc.id, placeId) : null;
        const [before] = await tx
          .select()
          .from(stationPlaces)
          .where(and(eq(stationPlaces.locationId, loc.id), eq(stationPlaces.stationId, stationId)));
        if ((before?.placeId ?? null) === placeId) return loadStoragePlaces(tx, loc);
        if (place)
          await tx
            .insert(stationPlaces)
            .values({
              orgId: loc.orgId,
              businessId: loc.businessId,
              locationId: loc.id,
              stationId,
              placeId: place.id,
            })
            .onConflictDoUpdate({
              target: [stationPlaces.locationId, stationPlaces.stationId],
              set: { placeId: place.id, updatedAt: new Date() },
            });
        else
          await tx
            .delete(stationPlaces)
            .where(
              and(eq(stationPlaces.locationId, loc.id), eq(stationPlaces.stationId, stationId)),
            );
        await record(tx, req.user, loc, {
          kind: 'station_set',
          placeId: place?.id ?? null,
          station: station.name,
          before: all.find((p) => p.id === before?.placeId)?.name ?? null,
          after: place?.name ?? null,
        });
        return loadStoragePlaces(tx, loc);
      }),
  );

  app.get(
    '/locations/:locationId/place-moves',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Stock carried between the places of a venue, newest first',
        security: bearer,
        params: locationParam,
        querystring: z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }),
        response: { 200: placeMovesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueOf(tx, req.user, req.params.locationId);
        const rows = await tx
          .select()
          .from(stockPlaceMoves)
          .where(
            and(
              eq(stockPlaceMoves.locationId, loc.id),
              gte(
                stockPlaceMoves.occurredAt,
                new Date(Date.now() - req.query.days * 24 * 60 * 60 * 1000),
              ),
            ),
          )
          .orderBy(desc(stockPlaceMoves.occurredAt), desc(stockPlaceMoves.id))
          .limit(MOVES_SHOWN);
        return { moves: await moveDtos(tx, rows) };
      }),
  );

  app.post(
    '/locations/:locationId/place-moves',
    {
      preHandler: receivePerm,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Carry stock from one place of a venue to another: two quantities change, no value and no entry (the same form sent twice moves once, 409 MOVE_EXISTS for other content)',
        security: bearer,
        params: locationParam,
        body: placeMoveInputSchema,
        response: { 200: placeMoveSchema, 201: placeMoveSchema, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const { isNew, move } = await withTenant(db, req.user.org, async (tx) => {
        const loc = await venueOf(tx, req.user, req.params.locationId);
        // The same form sent twice at once: the second waits here and finds the first.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`place-move:${b.id}`}, 0))`,
        );
        const note = b.note || null;
        const [before] = await tx
          .select()
          .from(stockPlaceMoves)
          .where(eq(stockPlaceMoves.id, b.id));
        if (before) {
          const [dto] = await moveDtos(tx, [before]);
          const text = (l: { stockItemId: string; qtyMilli: number }) =>
            `${l.stockItemId} ${l.qtyMilli}`;
          const same =
            before.locationId === loc.id &&
            before.fromPlaceId === b.fromPlaceId &&
            before.toPlaceId === b.toPlaceId &&
            before.note === note &&
            dto!.lines.map(text).sort().join() === b.lines.map(text).sort().join();
          if (!same) throw conflict('This move was already saved. Start a new one', 'MOVE_EXISTS');
          return { isNew: false, move: dto! };
        }
        if (!(await inventoryLiveSince(tx, loc.id)))
          throw conflict(
            `${loc.name} has no stock yet: post its first count first`,
            'INVENTORY_NOT_LIVE',
          );
        if (b.fromPlaceId === b.toPlaceId)
          throw new AppError(400, 'SAME_PLACE', 'Choose another place to move it to');
        const costing = await costingOf(tx, loc.businessId);
        const [{ currency }] = (await tx
          .select({ currency: businesses.currency })
          .from(businesses)
          .where(eq(businesses.id, loc.businessId))) as [{ currency: string }];
        const from = await chosenPlace(tx, loc.id, b.fromPlaceId);
        const to = await chosenPlace(tx, loc.id, b.toPlaceId);
        const ids = b.lines.map((l) => l.stockItemId);
        if (new Set(ids).size !== ids.length)
          throw new AppError(400, 'DUPLICATE_LINE', 'A stock item appears twice');
        const items = await tx
          .select()
          .from(stockItems)
          .where(and(inArray(stockItems.id, ids), eq(stockItems.businessId, loc.businessId)));
        if (items.length !== ids.length)
          throw new AppError(400, 'INVALID_REFERENCE', 'Unknown stock item for this business');
        const now = new Date();
        const who = await nameOf(tx, req.user);
        const base = { orgId: loc.orgId, businessId: loc.businessId, locationId: loc.id };
        const [row] = await tx
          .insert(stockPlaceMoves)
          .values({
            ...base,
            id: b.id,
            fromPlaceId: from.id,
            toPlaceId: to.id,
            note,
            byName: who,
            byMembershipId: req.user.mid,
            occurredAt: now,
          })
          .returning();
        await tx.insert(stockPlaceMoveLines).values(
          b.lines.map((l, i) => ({
            orgId: loc.orgId,
            moveId: b.id,
            lineNo: i + 1,
            stockItemId: l.stockItemId,
            qtyMilli: l.qtyMilli,
          })),
        );
        const account = await ledger.accountsByCode(tx, loc.businessId);
        const accountsOf = (item: { category: string }) => ({
          expenseAccountId: account(COST_OF_SALES_ACCOUNT[item.category as StockCategory]),
          inventoryAccountId: account(INVENTORY_ACCOUNT[item.category as StockCategory]),
        });
        const toKitchen: StockShift[] = [];
        const backOut: StockShift[] = [];
        const short: StockOutAmount[] = [];
        // in item id order, like every other writer, so two writers never lock levels in opposite orders
        for (const l of [...b.lines].sort((a, c) => (a.stockItemId < c.stockItemId ? -1 : 1))) {
          const key = { ...base, stockItemId: l.stockItemId };
          const level = await lockLevel(tx, key);
          await assertHeld(
            tx,
            from,
            items.find((i) => i.id === l.stockItemId)!,
            l.qtyMilli,
          );
          const info = {
            occurredAt: now,
            sourceType: 'stock_place_move',
            sourceId: b.id,
            byName: who,
          };
          const more = note ? `: ${note}` : '';
          const out = { ...info, kind: 'place_out' as const, note: `To ${to.name}${more}` };
          const into = { ...info, kind: 'place_in' as const, note: `From ${from.name}${more}` };
          const fromKey = { ...key, placeId: from.id };
          const toKey = { ...key, placeId: to.id };
          const accounts = accountsOf(items.find((i) => i.id === l.stockItemId)!);
          if (costing.valued(from.id) === costing.valued(to.id)) {
            // the value stays the venue's: only the quantity moves
            const valued = costing.valued(from.id) ? l.qtyMilli : 0;
            await recordStep(
              tx,
              fromKey,
              { level, movement: { qtyMilli: -l.qtyMilli, valuedMilli: -valued, valueMinor: 0 } },
              out,
            );
            await recordStep(
              tx,
              toKey,
              { level, movement: { qtyMilli: l.qtyMilli, valuedMilli: valued, valueMinor: 0 } },
              into,
            );
          } else if (costing.valued(from.id)) {
            // Simple: into a kitchen is when it is a cost
            const { step, valueMinor } = await wasteFrom(costing, fromKey, level, l.qtyMilli);
            await recordStep(tx, fromKey, step, out);
            await recordStep(tx, toKey, quantityOnly(step.level, l.qtyMilli), into);
            toKitchen.push({ ...accounts, valueMinor });
          } else {
            const { step, valueMinor } = await wasteFrom(costing, fromKey, level, l.qtyMilli);
            await recordStep(tx, fromKey, step, out);
            const back = await stockIn(
              tx,
              costing,
              toKey,
              { qtyMilli: l.qtyMilli, valueMinor },
              into,
              `Sold before it came back from ${from.name}`,
            );
            backOut.push({ ...accounts, valueMinor: -valueMinor });
            short.push({ ...accounts, valueMinor: back.shortMinor });
          }
        }
        const entry = {
          ...base,
          entryDate: tradingDay(now, loc.timezone, loc.dayRolloverHour),
          currency: currency as CurrencyCode,
          sourceId: b.id,
        };
        for (const draft of [
          stockCostEntry({
            ...entry,
            sourceType: 'stock_to_kitchen',
            description: `Stock from ${from.name} to ${to.name}`,
            shifts: toKitchen,
          }),
          stockCostEntry({
            ...entry,
            sourceType: 'stock_from_kitchen',
            description: `Stock back from ${from.name} to ${to.name}`,
            shifts: backOut,
          }),
          stockSaleEntry({
            ...entry,
            sourceType: 'stock_shortfall',
            label: `stock from ${from.name}`,
            amounts: short,
          }),
        ])
          if (draft) await ledger.postInTx(tx, draft);
        const [dto] = await moveDtos(tx, [row!]);
        return { isNew: true, move: dto! };
      });
      return reply.code(isNew ? 201 : 200).send(move);
    },
  );
};
