import { schema } from '@tably/db/pg';
import {
  areaInputSchema,
  areaRemoveSchema,
  areaRenameSchema,
  diningTableInputSchema,
  diningTableSchema,
  diningTableUpdateSchema,
  errorResponseSchema,
  floorRoomInputSchema,
  freeSpots,
  tablePlanSchema,
  uuidSchema,
  type TablePlan,
} from '@tably/domain';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { dropEmptyRooms, loadRooms } from '../floor-rooms';
import { assertVenue } from '../head-office';
import { venueLink } from '../relay/link';

const { diningTables, floorRooms, locations, orders } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });

type TableRow = typeof diningTables.$inferSelect;

export const tableDto = (t: TableRow) => ({
  id: t.id,
  name: t.name,
  area: t.area,
  seats: t.seats,
  posX: t.posX,
  posY: t.posY,
  isActive: t.isActive,
});

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The open order on each of these tables, by table id. */
async function openOrders(tx: Tx, tableIds: string[]): Promise<Map<string, number>> {
  if (tableIds.length === 0) return new Map();
  const rows = await tx
    .select({ tableId: orders.tableId, n: orders.orderNumber })
    .from(orders)
    .where(and(inArray(orders.tableId, tableIds), eq(orders.status, 'open')));
  return new Map(rows.map((r) => [r.tableId!, r.n]));
}

/**
 * Tables with an open order cannot go. The rows must be locked (`for update`): opening an order takes a share lock on
 * its table, so an order and a removal at the same moment queue up and one of them sees the other.
 */
async function assertFree(tx: Tx, tables: TableRow[]): Promise<void> {
  const open = await openOrders(
    tx,
    tables.map((t) => t.id),
  );
  const busy = tables.filter((t) => open.has(t.id));
  if (busy.length === 0) return;
  const which = busy
    .slice(0, 3)
    .map((t) => `${t.name} (order #${open.get(t.id)})`)
    .join(', ');
  throw conflict(
    `${busy.length === 1 ? 'This table has' : 'These tables have'} an open order: ${which}${
      busy.length > 3 ? ` and ${busy.length - 3} more` : ''
    }. Finish or cancel it first.`,
    'TABLE_IN_USE',
  );
}

/**
 * The floor of a location as HQ sets it up: tables, and areas, which are the names its tables carry (an area exists
 * as long as it has a table). Removing a table retires it, so old orders keep it. A Relay location's tablets get the
 * changes with the Relay's next HQ copy.
 */
export const tableRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('location:manage');

  async function venue(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(req.user, loc);
    await assertVenue(tx, loc.id);
    return loc;
  }
  const activeTables = (tx: Tx, locationId: string) =>
    tx
      .select()
      .from(diningTables)
      .where(and(eq(diningTables.locationId, locationId), eq(diningTables.isActive, true)))
      .orderBy(asc(diningTables.area), asc(diningTables.name));

  const plan = async (tx: Tx, locationId: string): Promise<TablePlan> => {
    const tables = await activeTables(tx, locationId);
    const open = await openOrders(
      tx,
      tables.map((t) => t.id),
    );
    return {
      rooms: await loadRooms(tx, locationId),
      tables: tables.map((t) => ({ ...tableDto(t), openOrderNumber: open.get(t.id) ?? null })),
      link: await venueLink(tx, locationId),
    };
  };

  const named = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict('A table with that name already exists', 'DUPLICATE_NAME');
      throw err;
    }
  };

  app.get(
    '/locations/:locationId/tables',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary: 'The tables of a location, with the open order of each',
        security: bearer,
        params: locationParam,
        response: { 200: tablePlanSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req, req.params.locationId);
        return plan(tx, loc.id);
      }),
  );

  app.post(
    '/locations/:locationId/tables',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary: 'Add a table to the floor plan',
        security: bearer,
        params: locationParam,
        body: diningTableInputSchema,
        response: { 201: diningTableSchema, ...errors },
      },
    },
    async (req, reply) => {
      const row = await named(() =>
        withTenant(db, req.user.org, async (tx) => {
          const loc = await venue(tx, req, req.params.locationId);
          const tables = await activeTables(tx, loc.id);
          const b = req.body;
          const area = tables.find((t) => sameName(t.area, b.area))?.area ?? b.area;
          const [spot] = freeSpots(
            tables.filter((t) => t.area === area),
            1,
          );
          const [t] = await tx
            .insert(diningTables)
            .values({
              name: b.name,
              seats: b.seats,
              area,
              posX: b.posX ?? spot!.posX,
              posY: b.posY ?? spot!.posY,
              orgId: req.user.org,
              businessId: loc.businessId,
              locationId: loc.id,
            })
            .returning();
          return t!;
        }),
      );
      return reply.code(201).send(tableDto(row));
    },
  );

  app.patch(
    '/tables/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary: 'Edit, move or remove a table (removing is refused while it has an open order)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: diningTableUpdateSchema,
        response: { 200: diningTableSchema, ...errors },
      },
    },
    async (req) =>
      named(() =>
        withTenant(db, req.user.org, async (tx) => {
          const [found] = await tx
            .select()
            .from(diningTables)
            .where(eq(diningTables.id, req.params.id))
            .for('update');
          if (!found) throw notFound('Table not found');
          await venue(tx, req, found.locationId);
          const set: Partial<typeof diningTables.$inferInsert> = Object.fromEntries(
            Object.entries(req.body).filter(([, v]) => v !== undefined),
          );
          if (set.isActive === false && found.isActive) await assertFree(tx, [found]);
          if (set.area !== undefined && set.area !== found.area) {
            const others = (await activeTables(tx, found.locationId)).filter(
              (t) => t.id !== found.id,
            );
            const area = others.find((t) => sameName(t.area, set.area!))?.area ?? set.area;
            set.area = area;
            // Its old place may be taken in the new area.
            if (area !== found.area && set.posX === undefined && set.posY === undefined)
              Object.assign(
                set,
                freeSpots(
                  others.filter((t) => t.area === area),
                  1,
                )[0],
              );
          }
          if (Object.keys(set).length === 0) return tableDto(found);
          const [t] = await tx
            .update(diningTables)
            .set(set)
            .where(eq(diningTables.id, found.id))
            .returning();
          if (set.area !== undefined || set.isActive === false)
            await dropEmptyRooms(tx, found.locationId);
          return tableDto(t!);
        }),
      ),
  );

  // ─── areas ─────────────────────────────────────────────────────────────────

  app.post(
    '/locations/:locationId/areas',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary: 'Add an area with its first tables',
        security: bearer,
        params: locationParam,
        body: areaInputSchema,
        response: { 201: tablePlanSchema, ...errors },
      },
    },
    async (req, reply) => {
      const result = await named(() =>
        withTenant(db, req.user.org, async (tx) => {
          const loc = await venue(tx, req, req.params.locationId);
          const tables = await activeTables(tx, loc.id);
          const b = req.body;
          if (tables.some((t) => sameName(t.area, b.name)))
            throw conflict('There is already an area with that name', 'DUPLICATE_AREA');
          const taken = new Set(tables.map((t) => t.name.toLowerCase()));
          const names: string[] = [];
          for (let n = 1; names.length < b.tables; n++) {
            const name = `${b.prefix}${n}`;
            if (!taken.has(name.toLowerCase())) names.push(name);
          }
          const spots = freeSpots([], names.length);
          await tx.insert(diningTables).values(
            names.map((name, i) => ({
              ...spots[i]!,
              name,
              area: b.name,
              seats: b.seats,
              orgId: req.user.org,
              businessId: loc.businessId,
              locationId: loc.id,
            })),
          );
          return plan(tx, loc.id);
        }),
      );
      return reply.code(201).send(result);
    },
  );

  app.post(
    '/locations/:locationId/areas/rename',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary: 'Rename an area; its tables and their open orders stay as they are',
        security: bearer,
        params: locationParam,
        body: areaRenameSchema,
        response: { 200: tablePlanSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req, req.params.locationId);
        const { from, to } = req.body;
        const tables = await activeTables(tx, loc.id);
        if (!tables.some((t) => t.area === from)) throw notFound('Area not found');
        if (tables.some((t) => t.area !== from && sameName(t.area, to)))
          throw conflict('There is already an area with that name', 'DUPLICATE_AREA');
        await tx
          .update(diningTables)
          .set({ area: to })
          .where(and(eq(diningTables.locationId, loc.id), eq(diningTables.area, from)));
        await tx
          .update(floorRooms)
          .set({ area: to })
          .where(and(eq(floorRooms.locationId, loc.id), eq(floorRooms.area, from)));
        return plan(tx, loc.id);
      }),
  );

  app.put(
    '/locations/:locationId/areas/room',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary:
          'How an area is drawn on the floor plan: its background and a few words (decoration only)',
        security: bearer,
        params: locationParam,
        body: floorRoomInputSchema,
        response: { 200: tablePlanSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req, req.params.locationId);
        const { area, background, description } = req.body;
        const tables = await activeTables(tx, loc.id);
        if (!tables.some((t) => t.area === area)) throw notFound('Area not found');
        await tx
          .insert(floorRooms)
          .values({
            area,
            background,
            description,
            orgId: req.user.org,
            businessId: loc.businessId,
            locationId: loc.id,
          })
          .onConflictDoUpdate({
            target: [floorRooms.locationId, floorRooms.area],
            set: { background, description, updatedAt: new Date() },
          });
        return plan(tx, loc.id);
      }),
  );

  app.post(
    '/locations/:locationId/areas/remove',
    {
      preHandler: manage,
      schema: {
        tags: ['floor'],
        summary:
          'Remove an area: move its tables to another one, or remove them too (refused while one has an open order)',
        security: bearer,
        params: locationParam,
        body: areaRemoveSchema,
        response: { 200: tablePlanSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req, req.params.locationId);
        const { area, moveTo } = req.body;
        // Locked in one order (by id), so two removals cannot wait on each other.
        const tables = await tx
          .select()
          .from(diningTables)
          .where(
            and(
              eq(diningTables.locationId, loc.id),
              eq(diningTables.area, area),
              eq(diningTables.isActive, true),
            ),
          )
          .orderBy(asc(diningTables.id))
          .for('update');
        if (tables.length === 0) throw notFound('Area not found');
        if (moveTo === null) {
          await assertFree(tx, tables);
          await tx
            .update(diningTables)
            .set({ isActive: false })
            .where(
              inArray(
                diningTables.id,
                tables.map((t) => t.id),
              ),
            );
          await dropEmptyRooms(tx, loc.id);
          return plan(tx, loc.id);
        }
        const there = (await activeTables(tx, loc.id)).filter((t) => t.area === moveTo);
        if (moveTo === area || there.length === 0)
          throw notFound('The area to move the tables to was not found');
        const spots = freeSpots(there, tables.length);
        for (const [i, t] of tables.entries())
          await tx
            .update(diningTables)
            .set({ area: moveTo, ...spots[i]! })
            .where(eq(diningTables.id, t.id));
        await dropEmptyRooms(tx, loc.id);
        return plan(tx, loc.id);
      }),
  );
};
