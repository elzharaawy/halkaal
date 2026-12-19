import { schema } from '@tably/db/pg';
import {
  addLineSchema,
  createOrderSchema,
  diningTableInputSchema,
  diningTableSchema,
  errorResponseSchema,
  floorSchema,
  formatMinor,
  orderSchema,
  pairedDeviceSchema,
  paymentSchema,
  receiptSchema,
  refundSchema,
  takePaymentSchema,
  voidLineSchema,
  type Approval,
  removeLineQuerySchema,
  sendOrderSchema,
  sendResultSchema,
  computeTax,
  tradingDay,
  updateLineSchema,
  updateOrderSchema,
  uuidSchema,
  type Floor,
  type CurrencyCode,
  type Order,
  type OrderLine,
  type Payment,
  type Receipt,
} from '@tably/domain';
import { refundEntry, saleEntry } from '@tably/ledger';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import type { AuthService } from '../auth/service';
import type { LedgerService } from '../ledger/ledger-service';
import { AppError, forbidden, notFound } from '../errors';
import { DEVICE_TOKEN_HEADER } from '../plugins/auth';
import { loadPosMenu } from './menu';

const {
  accounts,
  payments,
  refundLines,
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
type PaymentRow = typeof payments.$inferSelect;

function paymentDto(p: PaymentRow): Payment {
  return {
    id: p.id,
    kind: p.kind as Payment['kind'],
    method: p.method as Payment['method'],
    amountMinor: p.amountMinor,
    tipMinor: p.tipMinor,
    tenderedMinor: p.tenderedMinor,
    changeMinor: p.changeMinor,
    reference: p.reference,
    label: p.label,
    takenByName: p.takenByName,
    reason: p.reason,
    approvedByName: p.approvedByName,
    createdAt: p.createdAt.toISOString(),
  };
}

function lineDto(l: LineRow, refundedQuantity = 0): OrderLine {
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
    voidedByName: l.voidedByName,
    voidApprovedByName: l.voidApprovedByName,
    refundedQuantity,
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
  const paymentRows = await tx
    .select()
    .from(payments)
    .where(inArray(payments.orderId, ids))
    .orderBy(asc(payments.createdAt), asc(payments.id));
  const refunds = paymentRows.some((p) => p.kind === 'refund')
    ? await tx
        .select({ lineId: refundLines.orderLineId, quantity: refundLines.quantity })
        .from(refundLines)
        .where(
          inArray(
            refundLines.orderLineId,
            lineRows.map((l) => l.id),
          ),
        )
    : [];
  const refundedQty = new Map<string, number>();
  for (const r of refunds) refundedQty.set(r.lineId, (refundedQty.get(r.lineId) ?? 0) + r.quantity);

  return rows.map((o) => {
    const all = paymentRows.filter((p) => p.orderId === o.id).map(paymentDto);
    const paid = all.filter((p) => p.kind === 'payment');
    const given = all.filter((p) => p.kind === 'refund');
    const paidMinor = paid.reduce((s, p) => s + p.amountMinor, 0);
    const lines = lineRows
      .filter((l) => l.orderId === o.id)
      .map((l) => lineDto(l, refundedQty.get(l.id) ?? 0));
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
      payments: all,
      paidMinor,
      tipsMinor: paid.reduce((s, p) => s + p.tipMinor, 0),
      refundedMinor: given.reduce((s, p) => s + p.amountMinor, 0),
      refundedTipsMinor: given.reduce((s, p) => s + p.tipMinor, 0),
      balanceMinor: net + tax - paidMinor,
    };
  });
}

export const orderRoutes: FastifyPluginAsyncZod<{
  db: Db;
  ledger: LedgerService;
  auth: AuthService;
}> = async (app, { db, ledger, auth }) => {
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
      const result = (await loadOrders(tx, [updated!]))[0]!;
      // Payments are never undone here: a change may not leave the bill below what was paid.
      if (result.balanceMinor < 0)
        throw conflict(
          `${formatMinor(result.paidMinor)} has already been paid; the bill cannot go below that`,
          'BELOW_PAID',
        );
      return result;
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
          .set({
            status: 'void',
            voidReason: req.query.reason,
            voidedAt: new Date(),
            voidedByName: await whoAmI(tx, req.user.mid),
          })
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
        const [paid] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.orderId, order.id))
          .limit(1);
        if (paid) throw conflict('This order has payments; it cannot be cancelled', 'HAS_PAYMENTS');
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

  // ─── payments ──────────────────────────────────────────────────────────────

  /** Post the paid order to the ledger: debit cash / card clearing, credit sales and sales tax. */
  /** The business's accounts by code; a missing one means the chart is not set up. */
  async function chartOf(tx: Tx, businessId: string) {
    const chart = await tx
      .select({ id: accounts.id, code: accounts.code })
      .from(accounts)
      .where(eq(accounts.businessId, businessId));
    const byCode = new Map(chart.map((a) => [a.code, a.id]));
    return (code: string) => {
      const id = byCode.get(code);
      if (!id) throw conflict(`The chart of accounts has no account ${code}`, 'LEDGER_NOT_READY');
      return id;
    };
  }
  const tenderAccount = (method: string) => (method === 'cash' ? '1000' : '1010');

  async function revenueAccounts(tx: Tx, orderId: string) {
    return new Map(
      (
        await tx
          .select({ id: orderLines.id, revenueAccountId: orderLines.revenueAccountId })
          .from(orderLines)
          .where(eq(orderLines.orderId, orderId))
      ).map((l) => [l.id, l.revenueAccountId]),
    );
  }

  /**
   * Who may do something needing `permission`: the signed-in person, or a manager approving it with
   * their PIN on this terminal. The PIN check runs (and counts failures) in its own transaction.
   */
  async function authorise(
    req: FastifyRequest,
    permission: string,
    approval: Approval | undefined,
  ): Promise<string | null> {
    if (req.user.perms.includes(permission)) return null;
    if (!approval)
      throw new AppError(403, 'APPROVAL_REQUIRED', 'A manager must approve this with their PIN');
    if (!req.user.bid || !req.user.lid)
      throw forbidden('Manager approval works on a terminal', 'APPROVAL_REQUIRED');
    const approver = await auth.approve(
      { orgId: req.user.org, businessId: req.user.bid, locationId: req.user.lid },
      approval.membershipId,
      approval.pin,
      permission,
    );
    return approver.displayName;
  }

  async function postSale(tx: Tx, row: OrderRow, order: Order) {
    const account = await chartOf(tx, row.businessId);
    const revenueOf = new Map(
      (
        await tx
          .select({ id: orderLines.id, revenueAccountId: orderLines.revenueAccountId })
          .from(orderLines)
          .where(eq(orderLines.orderId, row.id))
      ).map((l) => [l.id, l.revenueAccountId]),
    );
    const tenders = new Map<string, number>();
    for (const p of order.payments.filter((x) => x.kind === 'payment')) {
      const accountId = account(tenderAccount(p.method));
      // The drawer / card machine took the amount and the tip.
      tenders.set(accountId, (tenders.get(accountId) ?? 0) + p.amountMinor + p.tipMinor);
    }
    const draft = saleEntry({
      orgId: row.orgId,
      businessId: row.businessId,
      locationId: row.locationId,
      entryDate: row.tradingDay,
      currency: row.currency as CurrencyCode,
      orderId: row.id,
      orderLabel: `#${row.orderNumber} ${row.tradingDay}`,
      taxAccountId: account('2100'),
      lines: order.lines
        .filter((l) => l.status !== 'void')
        .map((l) => ({
          revenueAccountId: revenueOf.get(l.id) ?? account('4000'),
          netMinor: l.netMinor,
          taxMinor: l.taxMinor,
        })),
      tenders: [...tenders].map(([accountId, amountMinor]) => ({ accountId, amountMinor })),
      tips:
        order.tipsMinor > 0
          ? { accountId: account('2200'), amountMinor: order.tipsMinor }
          : undefined,
    });
    await ledger.postInTx(tx, draft);
  }

  app.post(
    '/orders/:id/payments',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Take a payment: cash (with change) or card (taken on the card machine). The order closes when paid in full.',
        security: bearer,
        params: idParam,
        body: takePaymentSchema,
        response: { 201: z.object({ order: orderSchema, payment: paymentSchema }), ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      let paymentId = '';
      const order = await mutate(req, req.params.id, b.version, async (tx, row) => {
        const current = (await loadOrders(tx, [row]))[0]!;
        if (current.pendingCount > 0)
          throw conflict('Send or remove the new items before taking payment', 'UNSENT_ITEMS');
        if (current.balanceMinor <= 0) throw conflict('There is nothing to pay', 'NOTHING_TO_PAY');
        if (b.amountMinor > current.balanceMinor)
          throw conflict(
            `Only ${formatMinor(current.balanceMinor)} is left to pay`,
            'MORE_THAN_DUE',
          );
        if (b.method === 'cash' && b.tenderedMinor < b.amountMinor + b.tipMinor)
          throw bad('NOT_ENOUGH_CASH', 'Cash handed over must cover the amount and the tip');
        const label = b.label ?? null;
        if (label && current.payments.some((p) => p.kind === 'payment' && p.label === label))
          throw conflict(`${label} is already paid`, 'PART_PAID');

        const [payment] = await tx
          .insert(payments)
          .values({
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            orderId: row.id,
            method: b.method,
            amountMinor: b.amountMinor,
            tipMinor: b.tipMinor,
            tenderedMinor: b.method === 'cash' ? b.tenderedMinor : null,
            changeMinor: b.method === 'cash' ? b.tenderedMinor - b.amountMinor - b.tipMinor : 0,
            reference: b.method === 'card' ? b.reference || null : null,
            label,
            takenByMembershipId: req.user.mid,
            takenByName: await whoAmI(tx, req.user.mid),
          })
          .returning({ id: payments.id });
        paymentId = payment!.id;

        if (b.amountMinor === current.balanceMinor) {
          await tx
            .update(orders)
            .set({ status: 'paid', closedAt: new Date() })
            .where(eq(orders.id, row.id));
          await postSale(tx, row, (await loadOrders(tx, [row]))[0]!);
        }
      });
      const payment = order.payments.find((p) => p.id === paymentId)!;
      return reply.code(201).send({ order, payment });
    },
  );

  app.get(
    '/orders/:id/receipt',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'The receipt: lines before tax, tax per rate, total and payments, in dollars',
        security: bearer,
        params: idParam,
        response: { 200: receiptSchema, ...errors },
      },
    },
    async (req): Promise<Receipt> =>
      withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx.select().from(orders).where(eq(orders.id, req.params.id));
        if (!row) throw notFound('Order not found');
        if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
          throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
        const order = (await loadOrders(tx, [row]))[0]!;
        const [place] = await tx
          .select({ business: businesses, location: locations })
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, row.locationId));
        if (!place) throw notFound('Location not found');
        const live = order.lines.filter((l) => l.status !== 'void');
        const taxes = new Map<number, number>();
        for (const l of live) taxes.set(l.taxRatePpm, (taxes.get(l.taxRatePpm) ?? 0) + l.taxMinor);
        const { business: biz, location: loc } = place;
        return {
          businessName: biz.name,
          legalName: biz.legalName,
          taxNumber: biz.taxNumber,
          locationName: loc.name,
          address: [loc.addressLine1, [loc.city, loc.postcode].filter(Boolean).join(' ')].filter(
            (x): x is string => !!x,
          ),
          orderNumber: order.orderNumber,
          tableName: order.tableName,
          orderType: order.type,
          serverName: order.openedByName,
          openedAt: order.openedAt,
          closedAt: order.closedAt,
          timezone: loc.timezone,
          lines: live.map((l) => ({
            name: l.name,
            quantity: l.quantity,
            modifiers: l.modifiers.map((m) => m.name),
            netMinor: l.netMinor,
          })),
          subtotalMinor: order.subtotalMinor,
          taxes: [...taxes]
            .sort(([a], [b]) => b - a)
            .map(([ratePpm, taxMinor]) => ({ ratePpm, taxMinor })),
          totalMinor: order.totalMinor,
          payments: order.payments,
          paidMinor: order.paidMinor,
          tipsMinor: order.tipsMinor,
          refundedMinor: order.refundedMinor,
          refundedTipsMinor: order.refundedTipsMinor,
          balanceMinor: order.balanceMinor,
        };
      }),
  );

  // ─── voids and refunds ──────────────────────────────────────────────────────

  app.post(
    '/orders/:id/lines/:lineId/void',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Void a line already sent to the kitchen, with a reason; staff need a manager to approve with their PIN',
        security: bearer,
        params: lineParam,
        body: voidLineSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) => {
      const approvedBy = await authorise(req, 'orders:void', req.body.approval);
      return mutate(req, req.params.id, req.body.version, async (tx, order) => {
        const line = await lockLine(tx, order, req.params.lineId);
        if (line.status === 'void') throw conflict('That line is already void', 'LINE_VOID');
        if (line.status === 'pending')
          throw conflict('New items are removed, not voided', 'LINE_PENDING');
        await tx
          .update(orderLines)
          .set({
            status: 'void',
            voidReason: req.body.reason,
            voidedAt: new Date(),
            voidedByName: await whoAmI(tx, req.user.mid),
            voidApprovedByName: approvedBy,
          })
          .where(eq(orderLines.id, line.id));
      });
    },
  );

  app.post(
    '/orders/:id/refunds',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Refund a paid bill, fully or by item, to cash or card: a new reversing payment and ledger entry',
        security: bearer,
        params: idParam,
        body: refundSchema,
        response: { 201: z.object({ order: orderSchema, refund: paymentSchema }), ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const approvedBy = await authorise(req, 'payments:refund', b.approval);
      let refundId = '';
      const order = await withTenant(db, req.user.org, async (tx) => {
        const row = await lockOrder(tx, req, req.params.id);
        if (row.status !== 'paid') throw conflict('Only a paid bill can be refunded', 'NOT_PAID');
        const current = (await loadOrders(tx, [row]))[0]!;
        const live = current.lines.filter((l) => l.status !== 'void');
        const prior = new Map<string, { net: number; tax: number }>();
        if (current.refundedMinor > 0) {
          const rows = await tx
            .select()
            .from(refundLines)
            .where(
              inArray(
                refundLines.orderLineId,
                live.map((l) => l.id),
              ),
            );
          for (const r of rows) {
            const p = prior.get(r.orderLineId) ?? { net: 0, tax: 0 };
            prior.set(r.orderLineId, { net: p.net + r.netMinor, tax: p.tax + r.taxMinor });
          }
        }
        const wanted =
          b.lines ??
          live
            .filter((l) => l.quantity > l.refundedQuantity)
            .map((l) => ({ lineId: l.id, quantity: l.quantity - l.refundedQuantity }));
        if (new Set(wanted.map((w) => w.lineId)).size !== wanted.length)
          throw bad('DUPLICATE_LINE', 'List each line once');

        const parts = wanted.map((w) => {
          const line = live.find((l) => l.id === w.lineId);
          if (!line) throw bad('UNKNOWN_LINE', 'That item is not on this bill');
          const remaining = line.quantity - line.refundedQuantity;
          if (w.quantity > remaining)
            throw conflict(
              remaining === 0
                ? `${line.name} has already been refunded`
                : `Only ${remaining} × ${line.name} can still be refunded`,
              'ALREADY_REFUNDED',
            );
          const before = prior.get(line.id) ?? { net: 0, tax: 0 };
          // The last of a line gives back exactly what is left, so refunds never exceed what was paid.
          const all = w.quantity === remaining;
          const net = all ? line.netMinor - before.net : line.unitPriceMinor * w.quantity;
          const tax = all
            ? line.taxMinor - before.tax
            : Math.min(computeTax(net, line.taxRatePpm).taxMinor, line.taxMinor - before.tax);
          return { line, quantity: w.quantity, net, tax };
        });
        const fullAfter = live.every((l) => {
          const p = parts.find((x) => x.line.id === l.id);
          return l.quantity - l.refundedQuantity - (p?.quantity ?? 0) === 0;
        });
        if (b.includeTips && !fullAfter)
          throw bad('TIPS_FULL_REFUND_ONLY', 'Tips can only be given back with a full refund');
        const tip = b.includeTips ? current.tipsMinor - current.refundedTipsMinor : 0;
        const amount = parts.reduce((s, p) => s + p.net + p.tax, 0);
        if (amount <= 0) throw conflict('There is nothing left to refund', 'NOTHING_TO_REFUND');

        const [refund] = await tx
          .insert(payments)
          .values({
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            orderId: row.id,
            kind: 'refund',
            method: b.method,
            amountMinor: amount,
            tipMinor: tip,
            tenderedMinor: null,
            changeMinor: 0,
            reference: b.method === 'card' ? b.reference || null : null,
            label: fullAfter && !b.lines ? 'Full refund' : 'Items',
            reason: b.reason,
            approvedByName: approvedBy,
            takenByMembershipId: req.user.mid,
            takenByName: await whoAmI(tx, req.user.mid),
          })
          .returning({ id: payments.id });
        refundId = refund!.id;
        await tx.insert(refundLines).values(
          parts.map((p) => ({
            orgId: row.orgId,
            paymentId: refundId,
            orderLineId: p.line.id,
            quantity: p.quantity,
            netMinor: p.net,
            taxMinor: p.tax,
          })),
        );

        const account = await chartOf(tx, row.businessId);
        const revenueOf = await revenueAccounts(tx, row.id);
        const loc = await locationOf(tx, row.locationId);
        await ledger.postInTx(
          tx,
          refundEntry({
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            // A refund belongs to the trading day it happens on, not the day of the sale.
            entryDate: tradingDay(new Date(), loc.timezone, loc.dayRolloverHour),
            currency: row.currency as CurrencyCode,
            orderId: row.id,
            refundId,
            refundLabel: `#${row.orderNumber} ${row.tradingDay}`,
            taxAccountId: account('2100'),
            lines: parts.map((p) => ({
              revenueAccountId: revenueOf.get(p.line.id) ?? account('4000'),
              netMinor: p.net,
              taxMinor: p.tax,
            })),
            tenders: [{ accountId: account(tenderAccount(b.method)), amountMinor: amount + tip }],
            tips: tip > 0 ? { accountId: account('2200'), amountMinor: tip } : undefined,
          }),
        );
        const [updated] = await tx
          .update(orders)
          .set({ version: row.version + 1 })
          .where(eq(orders.id, row.id))
          .returning();
        return (await loadOrders(tx, [updated!]))[0]!;
      });
      const refund = order.payments.find((p) => p.id === refundId)!;
      return reply.code(201).send({ order, refund });
    },
  );

  async function locationOf(tx: Tx, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    return loc;
  }

  app.get(
    '/locations/:locationId/orders',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Closed (paid) bills of a trading day, newest first: for reprints and refunds',
        security: bearer,
        params: locationParam,
        querystring: z.object({ day: z.iso.date().optional() }),
        response: { 200: z.object({ day: z.string(), orders: z.array(orderSchema) }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        const day = req.query.day ?? tradingDay(new Date(), loc.timezone, loc.dayRolloverHour);
        const rows = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.locationId, loc.id),
              eq(orders.tradingDay, day),
              eq(orders.status, 'paid'),
            ),
          )
          .orderBy(sql`${orders.closedAt} desc nulls last`)
          .limit(100);
        return { day, orders: await loadOrders(tx, rows) };
      }),
  );
};
