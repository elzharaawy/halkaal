import { schema } from '@tably/db/pg';
import {
  addLineSchema,
  closeFreeSchema,
  compOrderSchema,
  createOrderSchema,
  errorResponseSchema,
  floorDrawer,
  floorSchema,
  giveDiscountSchema,
  newId,
  orderSchema,
  pairedDeviceSchema,
  placeOrderSchema,
  paymentCheckState,
  paymentSchema,
  receiptPrintingSchema,
  receiptSchema,
  refundSchema,
  removeDiscountSchema,
  takePaymentSchema,
  voidLineSchema,
  removeLineQuerySchema,
  sendOrderSchema,
  sendResultSchema,
  tradingDay,
  withoutContact,
  uncompLineSchema,
  updateLineSchema,
  updateOrderSchema,
  uuidSchema,
  type Floor,
  type GivenDiscount,
  type Order,
  type OrderLine,
  OTHER_DISCOUNT,
  type Payment,
  type PaymentCheck,
  type PlaceOrder,
  type Receipt,
} from '@tably/domain';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation, conflict, violatedConstraint } from '../authz';
import { assertNewOrders, checksOf, countToCheck, openDrawerOf } from '../cash/control';
import { withTenant, type Db, type Tx } from '../db';
import { nameOf } from '../finance/bank';
import { keepRate, receiptRate } from '../receipts/second-currency';
import { assertVenue } from '../head-office';
import { makeApprover, makeAuthorise } from '../approval';
import {
  assertNotOwn,
  chargeAccount,
  customerIn,
  isOwnAccount,
  keptCustomers,
  lockAccount,
} from '../customers/accounts';
import type { AccessClaims } from '../auth/claims';
import type { AuthService } from '../auth/service';
import type { LedgerService } from '../ledger/ledger-service';
import { postRefund } from '../ledger/postings';
import { settleBill } from '../ledger/settle';
import { kitchenLine, saveKitchen, settleTickets } from '../kitchen/states';
import { guardWaiter, memberName } from '../orders/moves';
import { openOrder, sendPending, tableTaken } from '../orders/open';
import { assertNotRelayOwned } from '../relay/owned';
import { forbidden, notFound } from '../errors';
import { DEVICE_TOKEN_HEADER } from '../plugins/auth';
import {
  askForVoid,
  buildOrder,
  checkCancel,
  checkChange,
  checkCloseFree,
  checkDelivery,
  checkEditable,
  checkNewOrder,
  checkNotBelowPaid,
  checkPayment,
  checkPlacedTotal,
  checkRemoveDiscount,
  checkUncomp,
  checkVoidable,
  removalOf,
  requireReason,
  findDiscount,
  findMenuItem,
  isAlcohol,
  planComp,
  planDiscount,
  planRefund,
  refundTenders,
  placedAlready,
  placedLines,
  priceLine,
  receiptOf,
  refundedAsks,
  samePlacement,
  voidedKitchen,
  waitsForCheck,
  withoutCarried,
  type LineRecord,
  type RefundedSoFar,
} from '@tably/pos-core';
import { posDiscounts } from './discounts';
import { loadPosMenu } from './menu';
import { loadRooms } from '../floor-rooms';
import { tableDto } from './tables';

/** Cash refused after the blind count: the drawer's cash is fixed until the shift closes. */
export const drawerCounted = () =>
  conflict('The drawer has been counted: close the shift before moving cash', 'DRAWER_COUNTED');

const {
  payments,
  shifts,
  refundLines,
  businesses,
  locations,
  diningTables,
  orders,
  orderLines,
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

const iso = (d: Date | null) => (d ? d.toISOString() : null);

type OrderRow = typeof orders.$inferSelect;
type LineRow = typeof orderLines.$inferSelect;
type PaymentRow = typeof payments.$inferSelect;

type Whose = Awaited<ReturnType<typeof keptCustomers>>;

function paymentDto(p: PaymentRow, whose: Whose, checks: readonly PaymentCheck[]): Payment {
  // A copy merged since reads as the customer that was kept.
  const customer = p.customerId ? whose.get(p.customerId) : undefined;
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
    customerId: customer?.id ?? p.customerId,
    customerName: customer?.name ?? null,
    check: paymentCheckState(p.toCheck, checks),
    createdAt: p.createdAt.toISOString(),
  };
}

/** The stored line as pos-core reads it (tax and refunds are worked out there). */
export function lineRecord(l: LineRow): LineRecord {
  return {
    id: l.id,
    menuItemId: l.menuItemId,
    name: l.name,
    quantity: l.quantity,
    unitPriceMinor: l.unitPriceMinor,
    taxRatePpm: l.taxRatePpm,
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
    voidAskedByName: l.voidAskedByName,
    kitchen: l.kitchen,
    comps: l.comps,
    alcohol: l.alcohol,
    discount: l.discount,
    carried: l.carried,
  };
}

/** Build the API shape of orders (with their lines) in two queries, whatever the count. */
export async function loadOrders(tx: Tx, rows: OrderRow[]): Promise<Order[]> {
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
  const whose = await keptCustomers(tx, [
    ...new Set([...rows, ...paymentRows].flatMap((x) => (x.customerId ? [x.customerId] : []))),
  ]);
  const checks = await checksOf(
    tx,
    paymentRows.filter((p) => p.toCheck).map((p) => p.id),
  );
  const refundedQty = new Map<string, number>();
  for (const r of refunds) refundedQty.set(r.lineId, (refundedQty.get(r.lineId) ?? 0) + r.quantity);

  return rows.map((o) =>
    buildOrder({
      order: {
        id: o.id,
        locationId: o.locationId,
        orderNumber: o.orderNumber,
        tradingDay: o.tradingDay,
        type: o.type as Order['type'],
        status: o.status as Order['status'],
        tableId: o.tableId,
        covers: o.covers,
        note: o.note,
        version: o.version,
        currency: o.currency,
        openedAt: o.openedAt.toISOString(),
        openedByName: o.openedByName,
        serverMembershipId: o.serverMembershipId ?? o.openedByMembershipId,
        serverName: o.serverName ?? o.openedByName,
        splitAt: iso(o.splitAt),
        mergedInto: o.mergedInto,
        receiptPrintedAt: iso(o.receiptPrintedAt),
        billRequestedAt: iso(o.billRequestedAt),
        closedAt: iso(o.closedAt),
        discount: o.discount,
        customerId: o.customerId ? (whose.get(o.customerId)?.id ?? null) : null,
        delivery: o.delivery,
      },
      lines: lineRows.filter((l) => l.orderId === o.id).map(lineRecord),
      payments: paymentRows
        .filter((p) => p.orderId === o.id)
        .map((p) => paymentDto(p, whose, checks.get(p.id) ?? [])),
      refundedQuantity: refundedQty,
      tableName: o.tableId ? tableName.get(o.tableId) : null,
      customerName: o.customerId ? whose.get(o.customerId)?.name : null,
    }),
  );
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
    {
      anyWaiter = false,
      already,
    }: {
      /** Another waiter may do this on a protected bill too. */
      anyWaiter?: boolean;
      /** Sent again: true answers with the bill as it stands. */
      already?: (tx: Tx, order: OrderRow) => Promise<boolean>;
    } = {},
  ): Promise<Order> {
    return withTenant(db, req.user.org, async (tx) => {
      const order = await lockOrder(tx, req, orderId);
      await assertNotRelayOwned(tx, order.locationId);
      if (await already?.(tx, order)) return (await loadOrders(tx, [order]))[0]!;
      checkChange(order, version);
      if (!anyWaiter) await guardWaiter(tx, req.user, order);
      await change(tx, order);
      const [updated] = await tx
        .update(orders)
        .set({ version: order.version + 1 })
        .where(eq(orders.id, order.id))
        .returning();
      const result = (await loadOrders(tx, [updated!]))[0]!;
      checkNotBelowPaid(result);
      return result;
    });
  }

  /** Before a manager's PIN is asked for or counted: is this bill this waiter's to change? */
  const mayChange = (req: FastifyRequest, orderId: string) =>
    withTenant(db, req.user.org, async (tx) => {
      const row = await orderToRead(tx, req.user, orderId);
      if (row.status === 'open') await guardWaiter(tx, req.user, row);
    });
  const whoAmI = memberName;
  const authorise = makeAuthorise(auth);
  const approverOf = makeApprover(auth);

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

  // ─── floor plan ────────────────────────────────────────────────────────────

  app.get(
    '/locations/:locationId/floor',
    {
      preHandler: usePos,
      schema: {
        tags: ['floor'],
        summary: 'Tables with their open orders, plus open takeaways and deliveries',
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
          .where(eq(diningTables.locationId, req.params.locationId))
          .orderBy(asc(diningTables.area), asc(diningTables.name));
        const openRows = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.locationId, req.params.locationId), eq(orders.status, 'open')))
          .orderBy(asc(orders.openedAt));
        const open = await loadOrders(tx, openRows);
        const byTable = new Map(open.filter((o) => o.tableId).map((o) => [o.tableId!, o]));
        return {
          rooms: await loadRooms(tx, req.params.locationId),
          // A removed table stays until its bill is closed (one taken on a Relay HQ had not heard from).
          tables: tables
            .filter((t) => t.isActive || byTable.has(t.id))
            .map((t) => {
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
                      serverMembershipId: o.serverMembershipId,
                      serverName: o.serverName,
                      allSent: o.lines.length > 0 && o.pendingCount === 0,
                      billRequestedAt: o.billRequestedAt,
                    }
                  : null,
              };
            }),
          takeaways: open.filter((o) => !o.tableId).map(withoutContact),
          drawer: floorDrawer(await openDrawerOf(tx, req.params.locationId), new Date()),
          paymentsToCheck: req.user.perms.includes('payments:confirm')
            ? await countToCheck(tx, req.params.locationId)
            : null,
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
      checkNewOrder(b);
      try {
        const order = await withTenant(db, req.user.org, async (tx) => {
          const loc = await requireLocation(tx, req, b.locationId);
          await assertNotRelayOwned(tx, loc.id);
          await assertVenue(tx, loc.id);
          const now = new Date();
          await assertNewOrders(tx, loc.id, now);
          const row = await openOrder(
            tx,
            loc,
            { membershipId: req.user.mid, name: await whoAmI(tx, req.user.mid) },
            { type: b.type, tableId: b.tableId, covers: b.covers, note: b.note },
            now,
          );
          return (await loadOrders(tx, [row]))[0]!;
        });
        return reply.code(201).send(order);
      } catch (err) {
        if (violatedConstraint(err) === null) throw err;
        throw await withTenant(db, req.user.org, (tx) => tableTaken(tx, b.tableId));
      }
    },
  );

  /** This very request made an order before (a second tap, a lost answer): that order. Another one has its id: 409. */
  async function placedBefore(tx: Tx, asked: PlaceOrder): Promise<Order | null> {
    const [row] = await tx.select().from(orders).where(eq(orders.id, asked.id));
    if (!row) return null;
    if (row.locationId !== asked.locationId)
      throw conflict('An order with that id already exists', 'ORDER_EXISTS');
    const order = (await loadOrders(tx, [row]))[0]!;
    if (!samePlacement(order, asked)) throw placedAlready(order);
    return order;
  }

  app.post(
    '/orders/place',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'A whole new order in one go: opened, its items sent to the kitchen, its discount given; all or nothing. Sent twice, it is placed once',
        security: bearer,
        body: placeOrderSchema,
        response: { 200: orderSchema, 201: orderSchema, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      checkNewOrder(b);
      const before = await withTenant(db, req.user.org, async (tx) => {
        await requireLocation(tx, req, b.locationId);
        return placedBefore(tx, b);
      });
      if (before) return reply.code(200).send(before);
      const approvedByName = b.discount?.approval
        ? await authorise(req, 'orders:discount', b.discount.approval)
        : null;
      try {
        const { order, again } = await withTenant(db, req.user.org, async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`place:${b.id}`}, 0))`,
          );
          const loc = await requireLocation(tx, req, b.locationId);
          const there = await placedBefore(tx, b);
          if (there) return { order: there, again: true };
          await assertNotRelayOwned(tx, loc.id);
          await assertVenue(tx, loc.id);
          const now = new Date();
          await assertNewOrders(tx, loc.id, now);
          if (b.customerId) await customerIn(tx, loc.businessId, b.customerId);

          // Price and availability come from the menu as this location sells it; the tablet only says what it showed.
          const menu = await loadPosMenu(tx, loc.id);
          const known = await tx
            .select({
              id: menuItems.id,
              name: menuItems.name,
              revenueAccountId: menuCategories.revenueAccountId,
            })
            .from(menuItems)
            .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
            .where(
              and(
                eq(menuItems.businessId, loc.businessId),
                inArray(
                  menuItems.id,
                  b.lines.map((l) => l.menuItemId),
                ),
              ),
            );
          const itemOf = new Map(known.map((i) => [i.id, i]));
          const lines = placedLines(menu, b.lines, {
            nameOf: (id) => itemOf.get(id)?.name ?? null,
          });
          const who = { membershipId: req.user.mid, name: await whoAmI(tx, req.user.mid) };
          let discount: GivenDiscount | null = null;
          if (b.discount) {
            const pos = await posDiscounts(tx, loc.businessId);
            discount = planDiscount(
              { lines, hasPayments: false, billRequested: false },
              null,
              {
                ...findDiscount({ discounts: pos }, b.discount, OTHER_DISCOUNT),
                id: newId(),
                reason: b.discount.reason ?? null,
                at: now.toISOString(),
                byName: who.name,
                approvedByName,
              },
              {
                manager: approvedByName !== null || req.user.perms.includes('orders:discount'),
                limit: pos.limit,
              },
            ).given;
          }
          const row = await openOrder(
            tx,
            loc,
            who,
            {
              id: b.id,
              type: b.type,
              tableId: b.tableId,
              covers: b.covers,
              customerId: b.customerId,
              delivery: b.delivery,
              discount,
            },
            now,
          );
          await tx.insert(orderLines).values(
            lines.map((l) => ({
              id: l.id,
              orgId: req.user.org,
              orderId: row.id,
              menuItemId: l.menuItemId,
              name: l.name,
              quantity: l.quantity,
              unitPriceMinor: l.unitPriceMinor,
              taxRatePpm: l.taxRatePpm,
              revenueAccountId: itemOf.get(l.menuItemId!)?.revenueAccountId ?? null,
              alcohol: l.alcohol ?? false,
              seat: l.seat,
              course: l.course,
              note: l.note,
              modifiers: l.modifiers,
              stationId: l.stationId,
            })),
          );
          await sendPending(tx, row, now);
          const made = (await loadOrders(tx, [row]))[0]!;
          checkPlacedTotal(made, b.totalMinor);
          return { order: made, again: false };
        });
        return reply.code(again ? 200 : 201).send(order);
      } catch (err) {
        const broken = violatedConstraint(err);
        if (broken === null) throw err;
        if (broken === 'orders_open_table_unique')
          throw await withTenant(db, req.user.org, (tx) => tableTaken(tx, b.tableId));
        // An id that is taken, by an order or an item this person may not know of.
        throw conflict('An order with that id already exists', 'ORDER_EXISTS');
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
        summary:
          'Change covers, the order note, the customer or where a delivery goes, or say that the guests asked for the bill',
        security: bearer,
        params: idParam,
        body: updateOrderSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) => {
      const { version, billRequested, ...others } = req.body;
      // Any colleague may note that the guests asked for the bill.
      const anyWaiter = Object.values(others).every((v) => v === undefined);
      return mutate(
        req,
        req.params.id,
        version,
        async (tx, order) => {
          const set: Partial<typeof orders.$inferInsert> = {};
          if (req.body.split !== undefined)
            set.splitAt = req.body.split ? (order.splitAt ?? new Date()) : null;
          if (req.body.covers !== undefined) set.covers = req.body.covers;
          if (req.body.note !== undefined) set.note = req.body.note;
          if (billRequested !== undefined)
            set.billRequestedAt = billRequested ? (order.billRequestedAt ?? new Date()) : null;
          if (req.body.customerId !== undefined) {
            if (req.body.customerId) await customerIn(tx, order.businessId, req.body.customerId);
            set.customerId = req.body.customerId;
          }
          if (req.body.delivery) {
            checkDelivery(order.type as Order['type'], req.body.delivery);
            set.delivery = req.body.delivery;
          }
          if (Object.keys(set).length > 0)
            await tx.update(orders).set(set).where(eq(orders.id, order.id));
        },
        { anyWaiter },
      );
    },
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
        const item = findMenuItem(menu, b.menuItemId);
        const { unitPriceMinor: unit, modifiers: picked } = priceLine(item, b.modifierOptionIds);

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
          alcohol: isAlcohol(menu, item.id),
          seat: b.seat ?? null,
          course: b.course,
          note: b.note ?? null,
          modifiers: picked,
          stationId: item.stationId,
        });
        if (order.billRequestedAt)
          await tx.update(orders).set({ billRequestedAt: null }).where(eq(orders.id, order.id));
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

  /** The kitchen has one item less to make: its ticket may be done now. */
  async function voidLine(
    tx: Tx,
    req: FastifyRequest,
    line: LineRow,
    {
      reason,
      approvedBy = null,
      askedBy = null,
    }: { reason: string; approvedBy?: string | null; askedBy?: string | null | undefined },
  ) {
    const now = new Date();
    const who = await whoAmI(tx, req.user.mid);
    await tx
      .update(orderLines)
      .set({
        status: 'void',
        voidReason: reason,
        voidedAt: now,
        voidedByName: who,
        voidApprovedByName: approvedBy,
        voidAskedByName: askedBy,
        kitchen: voidedKitchen(line, who, now.toISOString()),
      })
      .where(eq(orderLines.id, line.id));
    await settleTickets(tx, [line.ticketId]);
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
        checkEditable(line);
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
        if (removalOf(line) === 'delete') {
          await tx.delete(orderLines).where(eq(orderLines.id, line.id));
          return;
        }
        if (!req.user.perms.includes('orders:void'))
          throw forbidden(
            'A manager must void items already sent to the kitchen',
            'MISSING_PERMISSION',
          );
        await voidLine(tx, req, line, { reason: requireReason(req.query.reason) });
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
      let ticketIds: string[] = [];
      const order = await mutate(req, req.params.id, req.body.version, async (tx, order) => {
        ticketIds = await sendPending(tx, order, new Date());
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
        const { needsVoidPermission } = checkCancel({ hasPayments: !!paid, hasSent: !!sent });
        if (needsVoidPermission && !req.user.perms.includes('orders:void'))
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

  /**
   * The location's open drawer shift, locked for share so it cannot close while a payment joins it.
   * Cash needs one (the drawer is counted against it); card payments join it when there is one.
   */
  async function openShift(tx: Tx, locationId: string, method: string) {
    const [shift] = await tx
      .select({ id: shifts.id, countedAt: shifts.countedAt })
      .from(shifts)
      .where(and(eq(shifts.locationId, locationId), eq(shifts.status, 'open')))
      .for('share');
    if (!shift && method === 'cash')
      throw conflict('Open the cash drawer (start a shift) before taking cash', 'NO_OPEN_SHIFT');
    // The drawer was counted for closing: its cash is fixed until the shift closes.
    if (shift?.countedAt && method === 'cash') throw drawerCounted();
    return shift?.id ?? null;
  }

  app.post(
    '/orders/:id/payments',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          "Take a payment: cash (with change), card (taken on the card machine) or guest credit (put on a customer's account; over its limit or on hold a manager must approve with their PIN; on a staff account another manager always must). The order closes when paid in full.",
        security: bearer,
        params: idParam,
        body: takePaymentSchema,
        response: { 201: z.object({ order: orderSchema, payment: paymentSchema }), ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      if (!req.user.perms.includes('payments:take'))
        throw forbidden('Your role does not take payments', 'MISSING_PERMISSION');
      if (b.method === 'account' && b.approval) await mayChange(req, req.params.id);
      let paymentId = '';
      // A PIN is asked for only when the account needs one, so without it `chargeAccount` decides.
      const approver =
        b.method === 'account' && b.approval
          ? await approverOf(
              req,
              'customers:manage',
              b.approval,
              // A manager's own bill needs another one, although they may approve everybody else's.
              await withTenant(db, req.user.org, (tx) =>
                isOwnAccount(tx, req.user.sub, b.customerId),
              ),
            )
          : null;
      const order = await mutate(req, req.params.id, b.version, async (tx, row) => {
        const plan = checkPayment((await loadOrders(tx, [row]))[0]!, b);
        const label = b.label ?? null;
        const now = new Date();
        const loc = await locationOf(tx, row.locationId);
        const account =
          b.method === 'account'
            ? await chargeAccount(tx, {
                businessId: row.businessId,
                customerId: b.customerId,
                amountMinor: b.amountMinor,
                day: tradingDay(now, loc.timezone, loc.dayRolloverHour),
                takenBy: {
                  userId: req.user.sub,
                  manager: req.user.perms.includes('customers:manage'),
                },
                approvedBy: approver,
              })
            : null;
        const takenByName = await whoAmI(tx, req.user.mid);

        const [payment] = await tx
          .insert(payments)
          .values({
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            orderId: row.id,
            shiftId: await openShift(tx, row.locationId, b.method),
            method: b.method,
            amountMinor: b.amountMinor,
            tipMinor: b.tipMinor,
            tenderedMinor: b.method === 'cash' ? b.tenderedMinor : null,
            changeMinor: plan.changeMinor,
            reference: b.method === 'card' ? b.reference || null : null,
            label,
            customerId: b.method === 'account' ? b.customerId : null,
            dueOn: account?.dueOn ?? null,
            // On a staff account somebody always approved it: whoever took it, when it needed no PIN.
            approvedByName: approver?.name ?? (account?.staff ? takenByName : null),
            takenByMembershipId: req.user.mid,
            takenByName,
            toCheck: waitsForCheck(loc.checkPayments, req.user.perms),
          })
          .returning({ id: payments.id });
        // Whose bill it is, unless staff already said so. A colleague is no customer.
        if (b.method === 'account' && !account?.staff && !row.customerId)
          await tx.update(orders).set({ customerId: b.customerId }).where(eq(orders.id, row.id));
        paymentId = payment!.id;

        if (plan.closesOrder) {
          await tx
            .update(orders)
            .set({ status: 'paid', closedAt: new Date() })
            .where(eq(orders.id, row.id));
          const paid = (await loadOrders(tx, [row]))[0]!;
          await settleBill(tx, ledger, row, paid, new Date(), row.tradingDay);
        }
      });
      const payment = order.payments.find((p) => p.id === paymentId)!;
      return reply.code(201).send({ order, payment });
    },
  );

  async function orderToRead(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx.select().from(orders).where(eq(orders.id, id));
    if (!row) throw notFound('Order not found');
    if (!canAccessLocation(c, { id: row.locationId, businessId: row.businessId }))
      throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
    return row;
  }

  async function receiptFor(tx: Tx, row: typeof orders.$inferSelect): Promise<Receipt> {
    const order = (await loadOrders(tx, [row]))[0]!;
    const [place] = await tx
      .select({ business: businesses, location: locations })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, row.locationId));
    if (!place) throw notFound('Location not found');
    const { business: biz, location: loc } = place;
    return receiptOf(order, {
      businessName: biz.name,
      legalName: biz.legalName,
      taxNumber: biz.taxNumber,
      locationName: loc.name,
      address: [loc.addressLine1, [loc.city, loc.postcode].filter(Boolean).join(' ')].filter(
        (x): x is string => !!x,
      ),
      timezone: loc.timezone,
      settings: {
        footer: biz.receiptFooter,
        showAddress: biz.receiptShowAddress,
        showTaxNumber: biz.receiptShowTaxNumber,
        logoPhotoId: biz.receiptLogoId,
      },
      second: await receiptRate(tx, row),
    });
  }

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
      withTenant(db, req.user.org, async (tx) =>
        receiptFor(tx, await orderToRead(tx, req.user, req.params.id)),
      ),
  );

  app.post(
    '/orders/:id/receipt/printing',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          "Before the browser prints a receipt: the bill keeps the second currency's rate of its first print, and a paid receipt's later prints say COPY",
        security: bearer,
        params: idParam,
        body: receiptPrintingSchema.nullish(),
        response: { 200: receiptSchema, ...errors },
      },
    },
    async (req): Promise<Receipt> =>
      withTenant(db, req.user.org, async (tx) => {
        let row = await orderToRead(tx, req.user, req.params.id);
        await assertNotRelayOwned(tx, row.locationId);
        let copy = false;
        if (row.status === 'paid') {
          const printId = req.body?.printId ?? newId();
          // Two tablets at once: the second waits here, and then finds the first one's.
          const [first] = await tx
            .update(orders)
            .set({ receiptPrintedAt: new Date(), receiptPrintId: printId })
            .where(and(eq(orders.id, row.id), isNull(orders.receiptPrintedAt)))
            .returning();
          row = first ?? (await orderToRead(tx, req.user, row.id));
          copy = row.receiptPrintId !== printId;
        }
        const { rate, kept } = await receiptRate(tx, row);
        const shown = { ...(await receiptFor(tx, row)), copy };
        if (!rate || kept || !shown.second) return shown;
        await keepRate(tx, {
          id: newId(),
          orgId: row.orgId,
          locationId: row.locationId,
          orderId: row.id,
          rateMilli: rate.rateMilli,
          step: rate.step,
          source: 'browser',
          printedAt: new Date(),
          byMembershipId: req.user.mid,
          byName: await nameOf(tx, req.user.sub),
        });
        return { ...(await receiptFor(tx, row)), copy };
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
          'Void a line already sent to the kitchen, with a reason; staff need a manager to approve with their PIN, or the open request of the kitchen (`askId`) that cannot make it',
        security: bearer,
        params: lineParam,
        body: voidLineSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) => {
      const { askId, reason, approval, version } = req.body;
      await mayChange(req, req.params.id);
      // The kitchen's word is enough for the item it asked about, while it asks.
      const approvedBy = askId ? null : await authorise(req, 'orders:void', approval);
      return mutate(
        req,
        req.params.id,
        version,
        async (tx, order) => {
          const line = await lockLine(tx, order, req.params.lineId);
          const ask = askId ? askForVoid(kitchenLine(line), askId) : null;
          checkVoidable(line);
          await voidLine(tx, req, line, {
            reason: ask?.reason ?? requireReason(reason),
            approvedBy,
            askedBy: ask?.byName,
          });
        },
        {
          already: async (tx, order) =>
            askId !== undefined &&
            askForVoid(kitchenLine(await lockLine(tx, order, req.params.lineId)), askId) === null,
        },
      );
    },
  );

  // ─── complimentary ─────────────────────────────────────────────────────────

  /** Close a bill nothing is left to pay on (given free, as a whole or what was left of it). */
  async function closeFree(tx: Tx, row: OrderRow) {
    const at = new Date();
    checkCloseFree((await loadOrders(tx, [row]))[0]!);
    const [closed] = await tx
      .update(orders)
      .set({ status: 'paid', closedAt: at })
      .where(eq(orders.id, row.id))
      .returning();
    const order = (await loadOrders(tx, [closed!]))[0]!;
    await settleBill(tx, ledger, row, order, at, row.tradingDay);
  }

  app.post(
    '/orders/:id/comps',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Give items, or the whole bill (no `lines`: it closes at once), free with a reason; staff need a manager to approve with their PIN',
        security: bearer,
        params: idParam,
        body: compOrderSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) => {
      const b = req.body;
      await mayChange(req, req.params.id);
      const approvedByName = await authorise(req, 'orders:void', b.approval);
      return mutate(req, req.params.id, b.version, async (tx, row) => {
        const order = (await loadOrders(tx, [row]))[0]!;
        const plan = planComp(
          { lines: order.lines, hasPayments: order.payments.length > 0 },
          b.lines,
          {
            reason: b.reason,
            at: new Date().toISOString(),
            byName: await whoAmI(tx, req.user.mid),
            approvedByName,
          },
        );
        for (const l of plan.lines)
          await tx.update(orderLines).set({ comps: l.comps }).where(eq(orderLines.id, l.lineId));
        if (plan.closes) await closeFree(tx, row);
      });
    },
  );

  app.post(
    '/orders/:id/lines/:lineId/uncomp',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Charge for a line given free again, while the bill is open',
        security: bearer,
        params: lineParam,
        body: uncompLineSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      mutate(req, req.params.id, req.body.version, async (tx, order) => {
        const line = await lockLine(tx, order, req.params.lineId);
        checkUncomp(lineRecord(line));
        await tx.update(orderLines).set({ comps: [] }).where(eq(orderLines.id, line.id));
      }),
  );

  // ─── discounts ─────────────────────────────────────────────────────────────

  /** The whole bill's discount is given anew or taken off: what its items brought from other whole bills goes too. */
  async function dropBrought(tx: Tx, order: Order) {
    for (const l of order.lines)
      if (l.carried)
        await tx
          .update(orderLines)
          .set({ carried: withoutCarried(l, 'bill') })
          .where(eq(orderLines.id, l.id));
  }

  app.post(
    '/orders/:id/discount',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Give a discount on an item, or on the whole bill (no `lineId`), before tax; above the staff limit, or typed by hand, a manager must approve with their PIN',
        security: bearer,
        params: idParam,
        body: giveDiscountSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) => {
      const b = req.body;
      if (b.approval) await mayChange(req, req.params.id);
      // A PIN is asked for only above the limit, so without one the rule below decides.
      const approvedByName = b.approval
        ? await authorise(req, 'orders:discount', b.approval)
        : null;
      const manager = approvedByName !== null || req.user.perms.includes('orders:discount');
      return mutate(req, req.params.id, b.version, async (tx, row) => {
        const order = (await loadOrders(tx, [row]))[0]!;
        const pos = await posDiscounts(tx, row.businessId);
        const plan = planDiscount(
          {
            lines: order.lines,
            discount: order.discount,
            hasPayments: order.payments.length > 0,
            billRequested: row.billRequestedAt !== null,
          },
          b.lineId ?? null,
          {
            ...findDiscount({ discounts: pos }, b, OTHER_DISCOUNT),
            id: newId(),
            reason: b.reason ?? null,
            at: new Date().toISOString(),
            byName: await whoAmI(tx, req.user.mid),
            approvedByName,
          },
          { manager, limit: pos.limit },
        );
        if (plan.lineId)
          await tx
            .update(orderLines)
            .set({
              discount: plan.given,
              carried: withoutCarried(
                order.lines.find((l) => l.id === plan.lineId)!,
                'item',
              ),
            })
            .where(eq(orderLines.id, plan.lineId));
        else {
          await tx.update(orders).set({ discount: plan.given }).where(eq(orders.id, row.id));
          await dropBrought(tx, order);
        }
      });
    },
  );

  app.post(
    '/orders/:id/discount/remove',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Take a discount off an item or the bill again, before anyone has paid',
        security: bearer,
        params: idParam,
        body: removeDiscountSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      mutate(req, req.params.id, req.body.version, async (tx, row) => {
        const order = (await loadOrders(tx, [row]))[0]!;
        const lineId = req.body.lineId ?? null;
        checkRemoveDiscount({ ...order, hasPayments: order.payments.length > 0 }, lineId);
        if (lineId)
          await tx
            .update(orderLines)
            .set({
              discount: null,
              carried: withoutCarried(
                order.lines.find((l) => l.id === lineId)!,
                'item',
              ),
            })
            .where(eq(orderLines.id, lineId));
        else {
          await tx.update(orders).set({ discount: null }).where(eq(orders.id, row.id));
          await dropBrought(tx, order);
        }
      }),
  );

  app.post(
    '/orders/:id/close',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Close a bill with nothing left to pay, without a payment',
        security: bearer,
        params: idParam,
        body: closeFreeSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) => mutate(req, req.params.id, req.body.version, closeFree),
  );

  app.post(
    '/orders/:id/refunds',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Refund a paid bill, fully or by item, to cash, card or the guest credit account it was put on: a new reversing payment and ledger entry',
        security: bearer,
        params: idParam,
        body: refundSchema,
        response: {
          // `refunds`: one for each way it went back (a bill paid in several ways goes back in several); `refund` the first.
          201: z.object({
            order: orderSchema,
            refund: paymentSchema,
            refunds: z.array(paymentSchema),
          }),
          ...errors,
        },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const approver = await approverOf(req, 'payments:refund', b.approval);
      const approvedBy = approver?.name ?? null;
      const refundIds: string[] = [];
      const order = await withTenant(db, req.user.org, async (tx) => {
        const row = await lockOrder(tx, req, req.params.id);
        await assertNotRelayOwned(tx, row.locationId);
        const current = (await loadOrders(tx, [row]))[0]!;
        const prior = new Map<string, Required<RefundedSoFar>>();
        if (current.refundedMinor > 0) {
          const rows = await tx
            .select()
            .from(refundLines)
            .where(
              inArray(
                refundLines.orderLineId,
                current.lines.map((l) => l.id),
              ),
            );
          for (const r of rows) {
            const p = prior.get(r.orderLineId) ?? {
              netMinor: 0,
              taxMinor: 0,
              discountMinor: 0,
            };
            prior.set(r.orderLineId, {
              netMinor: p.netMinor + r.netMinor,
              taxMinor: p.taxMinor + r.taxMinor,
              discountMinor: p.discountMinor + r.discountMinor,
            });
          }
        }
        const plan = planRefund(current, b, prior);
        const tenders = refundTenders(current, plan, b);
        // Always in the same order, so two refunds of shared bills never wait for each other.
        for (const id of tenders.flatMap((t) => t.customerId ?? []).sort()) {
          await lockAccount(tx, id);
          await assertNotOwn(tx, id, [req.user.sub, approver?.userId], 'refunds a bill to');
        }
        const loc = await locationOf(tx, row.locationId);
        const takenByName = await whoAmI(tx, req.user.mid);
        for (const t of tenders) {
          const refundId = newId();
          refundIds.push(refundId);
          await tx.insert(payments).values({
            id: refundId,
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            orderId: row.id,
            shiftId: await openShift(tx, row.locationId, t.method),
            kind: 'refund',
            method: t.method,
            amountMinor: t.amountMinor,
            tipMinor: t.tipMinor,
            tenderedMinor: null,
            changeMinor: 0,
            reference: t.method === 'card' ? b.reference || null : null,
            label: plan.label,
            reason: b.reason,
            approvedByName: approvedBy,
            customerId: t.customerId,
            takenByMembershipId: req.user.mid,
            takenByName,
          });
          if (t.parts.length > 0)
            await tx.insert(refundLines).values(
              t.parts.map((p) => ({
                orgId: row.orgId,
                paymentId: refundId,
                orderLineId: p.line.id,
                quantity: p.quantity,
                netMinor: p.netMinor,
                taxMinor: p.taxMinor,
                discountMinor: p.discountMinor,
              })),
            );
          await postRefund(tx, ledger, {
            row,
            refundId,
            method: t.method,
            customerId: t.customerId,
            amountMinor: t.amountMinor,
            tipMinor: t.tipMinor,
            parts: t.parts.map((p) => ({
              lineId: p.line.id,
              netMinor: p.netMinor,
              taxMinor: p.taxMinor,
              discountMinor: p.discountMinor,
            })),
            // A refund belongs to the trading day it happens on, not the day of the sale.
            entryDate: tradingDay(new Date(), loc.timezone, loc.dayRolloverHour),
          });
        }
        const [updated] = await tx
          .update(orders)
          .set({ version: row.version + 1 })
          .where(eq(orders.id, row.id))
          .returning();
        const after = (await loadOrders(tx, [updated!]))[0]!;
        // What the kitchen could not make, and is paid back in full, it has no longer to make.
        const settled = refundedAsks(
          after.lines,
          new Map(after.lines.map((l) => [l.id, l.refundedQuantity])),
          takenByName,
          new Date().toISOString(),
        );
        if (settled.size === 0) return after;
        await saveKitchen(tx, settled);
        await settleTickets(
          tx,
          after.lines.flatMap((l) => (settled.has(l.id) ? [l.ticketId] : [])),
        );
        return (await loadOrders(tx, [updated!]))[0]!;
      });
      const refunds = refundIds.map((id) => order.payments.find((p) => p.id === id)!);
      return reply.code(201).send({ order, refund: refunds[0]!, refunds });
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
        return { day, orders: (await loadOrders(tx, rows)).map(withoutContact) };
      }),
  );
};
