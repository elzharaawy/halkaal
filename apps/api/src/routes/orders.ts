import { schema } from '@tably/db/pg';
import {
  addLineSchema,
  createOrderSchema,
  diningTableInputSchema,
  diningTableSchema,
  errorResponseSchema,
  floorSchema,
  orderSchema,
  pairedDeviceSchema,
  removeLineQuerySchema,
  sendOrderSchema,
  sendResultSchema,
  computeTax,
  tradingDay,
  updateLineSchema,
  updateOrderSchema,
  uuidSchema,
  type Floor,
  type Order,
  type OrderLine,
} from '@tably/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { DEVICE_TOKEN_HEADER } from '../plugins/auth';
import { loadPosMenu } from './menu';

const {
  businesses,
  locations,
  memberships,
  users,
  diningTables,
  orderCounters,
  orders,
  orderLines,
  kitchenTickets,
  menuItems,
  menuCategories,
  taxCategories,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const idParam = z.object({ id: uuidSchema });
const locationParam = z.object({ locationId: uuidSchema });
const lineParam = z.object({ id: uuidSchema, lineId: uuidSchema });

const bad = (code: string, message: string) => new AppError(400, code, message);
const iso = (d: Date | null) => (d ? d.toISOString() : null);

type OrderRow = typeof orders.$inferSelect;
type LineRow = typeof orderLines.$inferSelect;

function lineDto(l: LineRow): OrderLine {
  const t = computeTax(l.unitPriceMinor * l.quantity, l.taxRatePpm);
  return {
    id: l.id,
    menuItemId: l.menuItemId,
    name: l.name,
    quantity: l.quantity,
    unitPriceMinor: l.unitPriceMinor,
    taxRatePpm: l.taxRatePpm,
    netMinor: t.netMinor,
    taxMinor: t.taxMinor,
    grossMinor: t.grossMinor,
    seat: l.seat,
    course: l.course,
    note: l.note,
    modifiers: l.modifiers,
    status: l.status as OrderLine['status'],
    stationId: l.stationId,
    ticketId: l.ticketId,
    sentAt: iso(l.sentAt),
    voidReason: l.voidReason,
  };
}

/** Build the API shape of orders (with their lines) in two queries, whatever the count. */
async function loadOrders(tx: Tx, rows: OrderRow[]): Promise<Order[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const lineRows = await tx
    .select()
    .from(orderLines)
    .where(inArray(orderLines.orderId, ids))
    .orderBy(asc(orderLines.course), asc(orderLines.createdAt), asc(orderLines.id));
  const tableIds = rows.flatMap((r) => (r.tableId ? [r.tableId] : []));
  const tables = tableIds.length
    ? await tx.select().from(diningTables).where(inArray(diningTables.id, tableIds))
    : [];
  const tableName = new Map(tables.map((t) => [t.id, t.name]));

  return rows.map((o) => {
    const lines = lineRows.filter((l) => l.orderId === o.id).map(lineDto);
    const live = lines.filter((l) => l.status !== 'void');
    const net = live.reduce((s, l) => s + l.netMinor, 0);
    const tax = live.reduce((s, l) => s + l.taxMinor, 0);
    return {
      id: o.id,
      locationId: o.locationId,
      orderNumber: o.orderNumber,
      tradingDay: o.tradingDay,
      type: o.type as Order['type'],
      status: o.status as Order['status'],
      tableId: o.tableId,
      tableName: o.tableId ? (tableName.get(o.tableId) ?? null) : null,
      covers: o.covers,
      note: o.note,
      version: o.version,
      currency: o.currency,
      openedAt: o.openedAt.toISOString(),
      openedByName: o.openedByName,
      closedAt: iso(o.closedAt),
      lines,
      subtotalMinor: net,
      taxMinor: tax,
      totalMinor: net + tax,
      pendingCount: lines.filter((l) => l.status === 'pending').length,
    };
  });
}

export const orderRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const usePos = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use'))
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
  };
  const manageLocations = app.requirePermission('location:manage');

  async function requireLocation(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    if (!canAccessLocation(req.user, loc))
      throw forbidden('That location is outside your access', 'OUT_OF_SCOPE');
    return loc;
  }

  async function lockOrder(tx: Tx, req: FastifyRequest, orderId: string): Promise<OrderRow> {
    const [row] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
    if (!row) throw notFound('Order not found');
    if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
      throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
    return row;
  }

  /** Lock an open order, check the caller's version, run the change, bump the version. */
  async function mutate(
    req: FastifyRequest,
    orderId: string,
    version: number | undefined,
    change: (tx: Tx, order: OrderRow) => Promise<void>,
  ): Promise<Order> {
    return withTenant(db, req.user.org, async (tx) => {
      const order = await lockOrder(tx, req, orderId);
      if (order.status !== 'open') throw conflict('This order is closed', 'ORDER_CLOSED');
      if (version !== undefined && version !== order.version)
        throw conflict(
          'This order changed on another device. Refresh and try again.',
          'VERSION_CONFLICT',
        );
      await change(tx, order);
      const [updated] = await tx
        .update(orders)
        .set({ version: order.version + 1 })
        .where(eq(orders.id, order.id))
        .returning();
      return (await loadOrders(tx, [updated!]))[0]!;
    });
  }

  async function whoAmI(tx: Tx, membershipId: string): Promise<string> {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  app.get(
    '/terminal/device',
    {
      preValidation: app.requireDevice,
      schema: {
        tags: ['terminal'],
        summary: 'Which location this device belongs to',
        headers: z.object({ [DEVICE_TOKEN_HEADER]: z.string() }),
        response: { 200: pairedDeviceSchema.shape.device, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      return withTenant(db, d.orgId, async (tx) => {
        const [row] = await tx
          .select({
            name: locations.name,
            businessName: businesses.name,
          })
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, d.locationId));
        if (!row) throw notFound('Location not found');
        return {
          id: d.deviceId,
          name: d.deviceName,
          kind: 'terminal' as const,
          orgId: d.orgId,
          businessId: d.businessId,
          businessName: row.businessName,
          locationId: d.locationId,
          locationName: row.name,
        };
      });
    },
  );

  // ─── tables (HQ) ───────────────────────────────────────────────────────────

  const tableDto = (t: typeof diningTables.$inferSelect) => ({
    id: t.id,
    name: t.name,
    area: t.area,
    seats: t.seats,
    posX: t.posX,
    posY: t.posY,
    isActive: t.isActive,
  });

  app.post(
    '/locations/:locationId/tables',
    {
      preHandler: manageLocations,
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
      try {
        const row = await withTenant(db, req.user.org, async (tx) => {
          const loc = await requireLocation(tx, req, req.params.locationId);
          const [t] = await tx
            .insert(diningTables)
            .values({
              ...req.body,
              orgId: req.user.org,
              businessId: loc.businessId,
              locationId: loc.id,
            })
            .returning();
          return t!;
        });
        return reply.code(201).send(tableDto(row));
      } catch (err) {
        if (isUniqueViolation(err))
          throw conflict('A table with that name already exists', 'DUPLICATE_NAME');
        throw err;
      }
    },
  );

  app.patch(
    '/tables/:id',
    {
      preHandler: manageLocations,
      schema: {
        tags: ['floor'],
        summary: 'Edit, move or retire a table',
        security: bearer,
        params: idParam,
        body: diningTableInputSchema.partial(),
        response: { 200: diningTableSchema, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const [found] = await tx
            .select()
            .from(diningTables)
            .where(eq(diningTables.id, req.params.id));
          if (!found) throw notFound('Table not found');
          await requireLocation(tx, req, found.locationId);
          const set = Object.fromEntries(
            Object.entries(req.body).filter(([, v]) => v !== undefined),
          );
          if (Object.keys(set).length === 0) return tableDto(found);
          const [t] = await tx
            .update(diningTables)
            .set(set)
            .where(eq(diningTables.id, found.id))
            .returning();
          return tableDto(t!);
        });
      } catch (err) {
        if (isUniqueViolation(err))
          throw conflict('A table with that name already exists', 'DUPLICATE_NAME');
        throw err;
      }
    },
  );

  // ─── floor plan ────────────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/floor',
    {
      preHandler: usePos,
      schema: {
        tags: ['floor'],
        summary: 'Tables with their open orders, plus open takeaway orders',
        security: bearer,
        params: locationParam,
        response: { 200: floorSchema, ...errors },
      },
    },
    async (req): Promise<Floor> =>
      withTenant(db, req.user.org, async (tx) => {
        await requireLocation(tx, req, req.params.locationId);
        const tables = await tx
          .select()
          .from(diningTables)
          .where(
            and(
              eq(diningTables.locationId, req.params.locationId),
              eq(diningTables.isActive, true),
            ),
          )
          .orderBy(asc(diningTables.area), asc(diningTables.name));
        const openRows = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.locationId, req.params.locationId), eq(orders.status, 'open')))
          .orderBy(asc(orders.openedAt));
        const open = await loadOrders(tx, openRows);
        const byTable = new Map(open.filter((o) => o.tableId).map((o) => [o.tableId!, o]));
        return {
          tables: tables.map((t) => {
            const o = byTable.get(t.id);
            return {
              ...tableDto(t),
              order: o
                ? {
                    id: o.id,
                    orderNumber: o.orderNumber,
                    covers: o.covers,
                    totalMinor: o.totalMinor,
                    openedAt: o.openedAt,
                    openedByName: o.openedByName,
                    allSent: o.lines.length > 0 && o.pendingCount === 0,
                  }
                : null,
            };
          }),
          takeaways: open.filter((o) => !o.tableId),
        };
      }),
  );

  // ─── orders ────────────────────────────────────────────────────────────────

  app.post(
    '/orders',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Open an order for a table or a takeaway',
        security: bearer,
        body: createOrderSchema,
        response: { 201: orderSchema, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      if (b.type === 'dine_in' && !b.tableId) throw bad('TABLE_REQUIRED', 'Choose a table');
      if (b.type === 'takeaway' && b.tableId) throw bad('INVALID_ORDER', 'Takeaway has no table');
      try {
        const order = await withTenant(db, req.user.org, async (tx) => {
          const loc = await requireLocation(tx, req, b.locationId);
          if (b.tableId) {
            const [table] = await tx
              .select()
              .from(diningTables)
              .where(and(eq(diningTables.id, b.tableId), eq(diningTables.locationId, loc.id)));
            if (!table || !table.isActive) throw notFound('Table not found');
            const [existing] = await tx
              .select({ id: orders.id })
              .from(orders)
              .where(and(eq(orders.tableId, table.id), eq(orders.status, 'open')));
            if (existing)
              throw new AppError(409, 'TABLE_OCCUPIED', 'That table already has an open order', {
                orderId: existing.id,
              });
          }
          const [biz] = await tx
            .select({ currency: businesses.currency })
            .from(businesses)
            .where(eq(businesses.id, loc.businessId));
          const day = tradingDay(new Date(), loc.timezone, loc.dayRolloverHour);
          const [counter] = await tx
            .insert(orderCounters)
            .values({ orgId: req.user.org, locationId: loc.id, tradingDay: day, lastNumber: 1 })
            .onConflictDoUpdate({
              target: [orderCounters.locationId, orderCounters.tradingDay],
              set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
            })
            .returning({ n: orderCounters.lastNumber });
          const [row] = await tx
            .insert(orders)
            .values({
              orgId: req.user.org,
              businessId: loc.businessId,
              locationId: loc.id,
              orderNumber: counter!.n,
              tradingDay: day,
              type: b.type,
              tableId: b.tableId ?? null,
              covers: b.covers,
              note: b.note ?? null,
              currency: biz!.currency,
              openedByMembershipId: req.user.mid,
              openedByName: await whoAmI(tx, req.user.mid),
            })
            .returning();
          return (await loadOrders(tx, [row!]))[0]!;
        });
        return reply.code(201).send(order);
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppError(409, 'TABLE_OCCUPIED', 'That table already has an open order');
        throw err;
      }
    },
  );

  app.get(
    '/orders/:id',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'An order with its lines and totals',
        security: bearer,
        params: idParam,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx.select().from(orders).where(eq(orders.id, req.params.id));
        if (!row) throw notFound('Order not found');
        if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
          throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
        return (await loadOrders(tx, [row]))[0]!;
      }),
  );

  app.patch(
    '/orders/:id',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Change covers or the order note',
        security: bearer,
        params: idParam,
        body: updateOrderSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      mutate(req, req.params.id, req.body.version, async (tx, order) => {
        const set: Partial<typeof orders.$inferInsert> = {};
        if (req.body.covers !== undefined) set.covers = req.body.covers;
        if (req.body.note !== undefined) set.note = req.body.note;
        if (Object.keys(set).length > 0)
          await tx.update(orders).set(set).where(eq(orders.id, order.id));
      }),
  );

  app.post(
    '/orders/:id/lines',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Add an item (with chosen modifiers) to an order',
        security: bearer,
        params: idParam,
        body: addLineSchema,
        response: { 201: orderSchema, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const order = await mutate(req, req.params.id, b.version, async (tx, order) => {
        // Price and availability come from the menu as this location sells it, never from the client.
        const menu = await loadPosMenu(tx, order.locationId);
        const item = menu.categories.flatMap((c) => c.items).find((i) => i.id === b.menuItemId);
        if (!item) throw new AppError(400, 'ITEM_UNAVAILABLE', 'That item is not on the menu here');

        const chosen = [...new Set(b.modifierOptionIds)];
        const picked: {
          optionId: string;
          groupName: string;
          name: string;
          priceDeltaMinor: number;
        }[] = [];
        for (const group of item.modifierGroups) {
          const inGroup = group.options.filter((o) => chosen.includes(o.id));
          if (inGroup.length < group.minSelect || inGroup.length > group.maxSelect) {
            throw bad(
              'MODIFIER_RULE',
              group.minSelect === group.maxSelect
                ? `Choose ${group.minSelect} for ${group.name}`
                : `Choose ${group.minSelect} to ${group.maxSelect} for ${group.name}`,
            );
          }
          for (const o of inGroup)
            picked.push({
              optionId: o.id,
              groupName: group.name,
              name: o.name,
              priceDeltaMinor: o.priceDeltaMinor,
            });
        }
        if (picked.length !== chosen.length)
          throw bad('MODIFIER_RULE', 'One of the chosen options does not belong to this item');

        const unit = item.priceMinor + picked.reduce((s, m) => s + m.priceDeltaMinor, 0);
        if (unit < 0) throw bad('MODIFIER_RULE', 'The item price cannot be negative');

        const [tax] = await tx
          .select()
          .from(taxCategories)
          .where(eq(taxCategories.id, item.taxCategoryId));
        const [cat] = await tx
          .select({ revenueAccountId: menuCategories.revenueAccountId })
          .from(menuItems)
          .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
          .where(eq(menuItems.id, item.id));
        await tx.insert(orderLines).values({
          orgId: req.user.org,
          orderId: order.id,
          menuItemId: item.id,
          name: item.name,
          quantity: b.quantity,
          unitPriceMinor: unit,
          taxRatePpm: tax!.ratePpm,
          revenueAccountId: cat?.revenueAccountId ?? null,
          seat: b.seat ?? null,
          course: b.course,
          note: b.note ?? null,
          modifiers: picked,
          stationId: item.stationId,
        });
      });
      return reply.code(201).send(order);
    },
  );

  async function lockLine(tx: Tx, order: OrderRow, lineId: string): Promise<LineRow> {
    const [line] = await tx
      .select()
      .from(orderLines)
      .where(and(eq(orderLines.id, lineId), eq(orderLines.orderId, order.id)));
    if (!line) throw notFound('Line not found');
    return line;
  }

  app.patch(
    '/orders/:id/lines/:lineId',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Change quantity, seat, course or note of a line not yet sent',
        security: bearer,
        params: lineParam,
        body: updateLineSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      mutate(req, req.params.id, req.body.version, async (tx, order) => {
        const line = await lockLine(tx, order, req.params.lineId);
        if (line.status !== 'pending')
          throw conflict('That line was already sent to the kitchen', 'LINE_SENT');
        const { version: _v, ...fields } = req.body;
        const set = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
        if (Object.keys(set).length > 0)
          await tx.update(orderLines).set(set).where(eq(orderLines.id, line.id));
      }),
  );

  app.delete(
    '/orders/:id/lines/:lineId',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Remove a line; voiding one already sent needs orders:void and a reason',
        security: bearer,
        params: lineParam,
        querystring: removeLineQuerySchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      mutate(req, req.params.id, req.query.version, async (tx, order) => {
        const line = await lockLine(tx, order, req.params.lineId);
        if (line.status === 'void') throw conflict('That line is already void', 'LINE_VOID');
        if (line.status === 'pending') {
          await tx.delete(orderLines).where(eq(orderLines.id, line.id));
          return;
        }
        if (!req.user.perms.includes('orders:void'))
          throw forbidden(
            'A manager must void items already sent to the kitchen',
            'MISSING_PERMISSION',
          );
        if (!req.query.reason) throw bad('REASON_REQUIRED', 'Give a reason for the void');
        await tx
          .update(orderLines)
          .set({ status: 'void', voidReason: req.query.reason })
          .where(eq(orderLines.id, line.id));
      }),
  );

  app.post(
    '/orders/:id/send',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Send every pending line to the kitchen, one ticket per station',
        security: bearer,
        params: idParam,
        body: sendOrderSchema,
        response: { 200: sendResultSchema, ...errors },
      },
    },
    async (req) => {
      const ticketIds: string[] = [];
      const order = await mutate(req, req.params.id, req.body.version, async (tx, order) => {
        const pending = await tx
          .select()
          .from(orderLines)
          .where(and(eq(orderLines.orderId, order.id), eq(orderLines.status, 'pending')));
        if (pending.length === 0) throw bad('NOTHING_TO_SEND', 'There is nothing new to send');
        const stations = [...new Set(pending.map((l) => l.stationId))];
        const now = new Date();
        for (const stationId of stations) {
          const [ticket] = await tx
            .insert(kitchenTickets)
            .values({
              orgId: req.user.org,
              locationId: order.locationId,
              orderId: order.id,
              stationId,
              sentAt: now,
            })
            .returning({ id: kitchenTickets.id });
          ticketIds.push(ticket!.id);
          await tx
            .update(orderLines)
            .set({ status: 'sent', sentAt: now, ticketId: ticket!.id })
            .where(
              and(
                eq(orderLines.orderId, order.id),
                eq(orderLines.status, 'pending'),
                stationId === null
                  ? sql`${orderLines.stationId} is null`
                  : eq(orderLines.stationId, stationId),
              ),
            );
        }
      });
      return { order, ticketIds };
    },
  );

  app.post(
    '/orders/:id/cancel',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Cancel an order nothing was sent for (opened by mistake)',
        security: bearer,
        params: idParam,
        body: sendOrderSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      mutate(req, req.params.id, req.body.version, async (tx, order) => {
        const [sent] = await tx
          .select({ id: orderLines.id })
          .from(orderLines)
          .where(and(eq(orderLines.orderId, order.id), eq(orderLines.status, 'sent')))
          .limit(1);
        if (sent && !req.user.perms.includes('orders:void'))
          throw forbidden(
            'A manager must cancel an order already sent to the kitchen',
            'MISSING_PERMISSION',
          );
        await tx
          .delete(orderLines)
          .where(and(eq(orderLines.orderId, order.id), eq(orderLines.status, 'pending')));
        await tx
          .update(orders)
          .set({ status: 'void', closedAt: new Date() })
          .where(eq(orders.id, order.id));
      }),
  );
};
