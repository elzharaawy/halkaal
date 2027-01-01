import { schema } from '@tably/db/sqlite';
import {
  addLineSchema,
  closeFreeSchema,
  compOrderSchema,
  createOrderSchema,
  DEFAULT_DISCOUNT_LIMIT,
  discountLabel,
  giveDiscountSchema,
  newId,
  OTHER_DISCOUNT,
  phoneEndOf,
  pinLoginRequestSchema,
  placeOrderSchema,
  posCustomerQuerySchema,
  printReceiptSchema,
  receiptPrintingSchema,
  reprintInputSchema,
  type ReprintResult,
  type PrintQueued,
  removeLineQuerySchema,
  sendOrderSchema,
  refundSchema,
  removeDiscountSchema,
  takePaymentSchema,
  tillCustomerInputSchema,
  tradingDay,
  withoutContact,
  type Delivery,
  type OrderType,
  uncompLineSchema,
  unpaidMark,
  updateLineSchema,
  updateOrderSchema,
  VENUE_FEATURES,
  voidLineSchema,
  type Floor,
  type GiveDiscount,
  type HeldBills,
  type Order,
  type PosMenu,
  type Receipt,
  type StaffListItem,
  type StaffToken,
  type TillCustomer,
  type VenueInfo,
  approvalsOf,
  floorDrawer,
} from '@tably/domain';
import {
  askForVoid,
  checkCancel,
  checkChange,
  checkCredit,
  checkCloseFree,
  checkEditable,
  checkDelivery,
  checkNewOrder,
  checkNotBelowPaid,
  checkPayment,
  checkPlacedTotal,
  checkRemoveDiscount,
  checkUncomp,
  checkVoidable,
  findDiscount,
  findMenuItem,
  isAlcohol,
  planComp,
  planDiscount,
  placedAlready,
  placedLines,
  planRefund,
  refundTenders,
  priceLine,
  receiptOf,
  refundedAsks,
  removalOf,
  requireReason,
  samePlacement,
  ticketsToSend,
  voidedKitchen,
  waitsForCheck,
  withoutCarried,
  type EventActor,
  type EventApprover,
  type KitchenTicketState,
  type OrderEventType,
  type OrderState,
  type PaymentRecord,
  type RefundLineRecord,
  type RelayLine,
} from '@tably/pos-core';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, STAFF_TOKEN_TTL_SECONDS, type RelayAuth, type StaffClaims } from './auth';
import { assertNewOrders, countToCheck, openDrawerOf } from './cash-control';
import type { RelayDb } from './db';
import { saveItems, settleTickets } from './kitchen-states';
import { drawerFor } from './drawer-routes';
import { eventTime, OCCURRED_AT_HEADER } from './event-time';
import { assertHere, assertNotHeld, heldBillOf, heldBillsOf, heldCount, holdOf } from './holds';
import { moneyOf, orderOf, paymentDto, priorRefunds, type StoredPayment } from './money';
import { kitchenTicketOf } from './tickets';
import { receipt as receiptLayout } from './print-layouts';
import { queueKitchenTickets, queuePrints, type PrintService } from './printing';
import { parse } from './parse';
import { keepReceiptRate, receiptRate } from './receipt-rates';
import { reprintTicket } from './reprints';
import { authoriseQueued, type AlertFacts } from './refused-approvals';
import type { Store, Writer } from './store';
import { guardWaiter } from './waiter';

export { orderOf };

const { liveOrders, liveTickets, liveTimeEntries, orderCounters, itemAvailability, livePayments } =
  schema;

const idParam = z.object({ id: z.uuid() });
const lineParam = z.object({ id: z.uuid(), lineId: z.uuid() });
const ticketParam = z.object({ id: z.uuid(), ticketId: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });

const notFound = (message: string) => new RelayError(404, 'NOT_FOUND', message);

export async function loadState(db: RelayDb, id: string): Promise<OrderState | null> {
  const [row] = await db.select().from(liveOrders).where(eq(liveOrders.id, id));
  return row ? (row.data as OrderState) : null;
}

/** A bill to change: refused while it is not sure that Tably and this PC have the same one (`holds.ts`). */
export async function stateToChange(db: RelayDb, id: string): Promise<OrderState | null> {
  await assertNotHeld(db, id);
  return loadState(db, id);
}

export async function saveState(db: RelayDb, state: OrderState): Promise<void> {
  await db
    .update(liveOrders)
    .set({
      status: state.status,
      tableId: state.tableId,
      version: state.version,
      data: state,
      updatedAt: new Date(),
    })
    .where(eq(liveOrders.id, state.id));
}

/** Items 86'd (or brought back) on this Relay's kitchen screens that the HQ copy does not know of yet (`HqData.pull`). */
export async function localAvailability(db: RelayDb): Promise<Map<string, boolean>> {
  const rows = await db.select().from(itemAvailability);
  return new Map(rows.map((r) => [r.itemId, r.isAvailable]));
}

/** The menu as the location sells it now: the HQ copy without items 86'd (in HQ or here). */
export function menuForSale(
  menu: PosMenu,
  unavailableInHq: readonly string[],
  local: ReadonlyMap<string, boolean>,
): PosMenu {
  const available = (id: string) => local.get(id) ?? !unavailableInHq.includes(id);
  return {
    ...menu,
    categories: menu.categories.map((c) => ({
      ...c,
      items: c.items.filter((i) => available(i.id)),
    })),
  };
}

/**
 * The terminal's API on the Relay (plan §4): the same paths, bodies, answers and errors as the cloud, on
 * SQLite through pos-core, with every change written to the outbox as an event.
 */
export function registerPosRoutes(
  app: FastifyInstance,
  {
    auth,
    store,
    printing,
    approvalKey,
  }: { auth: RelayAuth; store: Store; printing?: PrintService; approvalKey?: string },
) {
  const nameOf = (mid: string) =>
    auth.venue().snapshot.staff.find((m) => m.membershipId === mid)?.displayName ?? 'Staff';
  const tableName = (id: string) =>
    auth.venue().snapshot.tables.find((t) => t.id === id)?.name ?? null;
  const orderFor = (state: OrderState, money?: readonly StoredPayment[]): Order =>
    orderOf(state, tableName, money, auth.hq.customers.nameOf);
  const actor = (c: StaffClaims): EventActor => ({
    membershipId: c.mid,
    name: nameOf(c.mid),
    deviceId: c.did,
    hqAt: c.hq ?? null,
  });
  const here = (locationId: string) => {
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
  };

  /** Load an open order, check the version, change it, bump the version, save it and emit the event. */
  async function mutate(
    req: FastifyRequest,
    claims: StaffClaims,
    orderId: string,
    version: number | undefined,
    type: OrderEventType,
    change: (
      state: OrderState,
      w: Writer,
      money: StoredPayment[],
      /** When it happened (a tablet that was offline sends its own time) and when this Relay heard of it. */
      time: { at: Date; receivedAt: Date },
    ) => Promise<{
      type?: OrderEventType;
      lineIds?: string[];
      reason?: string;
      approvedByName?: string | null;
      approvedBy?: EventApprover | null;
      tickets?: KitchenTicketState[];
    } | void>,
    {
      anyWaiter = false,
      already,
    }: {
      /** Another waiter may do this on a protected bill too. */
      anyWaiter?: boolean;
      /** Sent again: true answers with the bill as it stands. */
      already?: (state: OrderState) => boolean;
    } = {},
  ): Promise<Order> {
    const { identity } = auth.venue();
    const time = eventTime(req);
    return store.write(identity, async (w) => {
      const state = await stateToChange(w.db, orderId);
      if (!state || state.locationId !== identity.locationId) throw notFound('Order not found');
      if (already?.(state))
        return orderFor(state, (await moneyOf(w.db, [state.id])).get(state.id) ?? []);
      checkChange(state, version);
      if (!anyWaiter) await guardWaiter(w.db, auth.venue(), claims, state, time.at);
      const money = (await moneyOf(w.db, [state.id])).get(state.id) ?? [];
      const extra = (await change(state, w, money, time)) ?? {};
      state.version += 1;
      const order = orderFor(state, money);
      checkNotBelowPaid(order);
      await saveState(w.db, state);
      w.emit({
        ...extra,
        type: extra.type ?? type,
        occurredAt: time.at.toISOString(),
        receivedAt: time.receivedAt.toISOString(),
        by: actor(claims),
        orderId: state.id,
        version: state.version,
        order: state,
      });
      return order;
    });
  }

  /** Before a manager's PIN is asked for or counted: is this bill this waiter's to change? */
  const mayChange = (req: FastifyRequest, claims: StaffClaims, orderId: string) =>
    store.read(async (db) => {
      const state = await stateToChange(db, orderId);
      if (state?.status === 'open')
        await guardWaiter(db, auth.venue(), claims, state, eventTime(req).at);
    });

  function findLine(state: OrderState, lineId: string): RelayLine {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) throw notFound('Line not found');
    return line;
  }

  // ─── where am I talking to ────────────────────────────────────────────────

  app.get('/api/v1/venue', async (): Promise<VenueInfo> => {
    const { identity } = auth.venue();
    return {
      mode: 'relay',
      relayName: identity.name,
      locationId: identity.locationId,
      locationName: identity.locationName,
      approvalKey,
      features: [...VENUE_FEATURES],
    };
  });

  // ─── device and staff sign-in ─────────────────────────────────────────────

  app.get('/api/v1/terminal/device', async (req) => {
    const d = await auth.device(req);
    const { identity } = auth.venue();
    return {
      id: d.deviceId,
      name: d.name,
      kind: d.kind,
      orgId: identity.orgId,
      businessId: identity.businessId,
      businessName: identity.businessName,
      locationId: identity.locationId,
      locationName: identity.locationName,
    };
  });

  app.get('/api/v1/terminal/staff', async (req): Promise<{ staff: StaffListItem[] }> => {
    await auth.device(req);
    const open = await store.read((db) =>
      db
        .select({ id: liveTimeEntries.membershipId })
        .from(liveTimeEntries)
        .where(eq(liveTimeEntries.status, 'open')),
    );
    const onShift = new Set(open.map((e) => e.id));
    return {
      staff: auth
        .venue()
        .snapshot.staff.map((m) => ({
          membershipId: m.membershipId,
          displayName: m.displayName,
          role: m.roleKey,
          canApprove: m.permissions.includes('orders:void'),
          approves: approvalsOf(m.permissions),
          roleName: m.roleName ?? m.roleKey,
          onShift: onShift.has(m.membershipId),
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    };
  });

  app.post('/api/v1/auth/pin-login', async (req): Promise<StaffToken> => {
    const d = await auth.device(req);
    const body = parse(pinLoginRequestSchema, req.body);
    const person = await auth.checkPin(body.membershipId, body.pin, d.deviceId);
    const { identity } = auth.venue();
    return {
      accessToken: await auth.sign({
        sub: person.userId,
        org: identity.orgId,
        mid: person.membershipId,
        bid: identity.businessId,
        lid: identity.locationId,
        role: person.roleKey,
        perms: person.permissions,
        did: d.deviceId,
        hq: auth.hqAt(),
      }),
      accessTokenExpiresIn: STAFF_TOKEN_TTL_SECONDS,
      membershipId: person.membershipId,
      displayName: person.displayName,
    };
  });

  // ─── menu and floor ───────────────────────────────────────────────────────

  app.get('/api/v1/locations/:locationId/menu', async (req): Promise<PosMenu> => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const { snapshot } = auth.venue();
    const local = await store.read(localAvailability);
    return menuForSale(snapshot.menu, snapshot.unavailableItemIds, local);
  });

  app.get('/api/v1/locations/:locationId/floor', async (req): Promise<Floor> => {
    const claims = await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const { snapshot } = auth.venue();
    const rows = await store.read((db) =>
      db
        .select()
        .from(liveOrders)
        .where(eq(liveOrders.status, 'open'))
        .orderBy(liveOrders.openedAt),
    );
    const money = await store.read((db) =>
      moneyOf(
        db,
        rows.map((r) => r.id),
      ),
    );
    const open = rows.map((r) => orderFor(r.data as OrderState, money.get(r.id)));
    const byTable = new Map(open.filter((o) => o.tableId).map((o) => [o.tableId!, o]));
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return {
      rooms: snapshot.rooms ?? [],
      tables: snapshot.tables
        // A table removed in HQ stays until its bill here is closed.
        .filter((t) => t.isActive || byTable.has(t.id))
        .sort((a, b) => cmp(a.area, b.area) || cmp(a.name, b.name))
        .map((t) => {
          const o = byTable.get(t.id);
          return {
            ...t,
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
                  billRequestedAt: o.billRequestedAt ?? null,
                }
              : null,
          };
        }),
      takeaways: open.filter((o) => !o.tableId).map(withoutContact),
      ...(await store.read(async (db) => ({
        drawer: floorDrawer(await openDrawerOf(db, snapshot.location), new Date()),
        paymentsToCheck: claims.perms.includes('payments:confirm') ? await countToCheck(db) : null,
        heldBills: await heldCount(db, snapshot.location.id),
      }))),
    };
  });

  /** Bills nobody can change now, and why (`holds.ts`). */
  app.get('/api/v1/locations/:locationId/held-bills', async (req): Promise<HeldBills> => {
    await auth.pos(req);
    const { locationId } = parse(locationParam, req.params);
    here(locationId);
    return store.read((db) => heldBillsOf(db, locationId, tableName));
  });

  // ─── orders ───────────────────────────────────────────────────────────────

  /** The table a new order is for. One taken while the tablet was offline is kept, even if HQ removed its table since. */
  function tableFor(tableId: string | null | undefined, queued: boolean) {
    if (!tableId) return undefined;
    const table = auth.venue().snapshot.tables.find((t) => t.id === tableId);
    if (!table || !(table.isActive || queued)) throw notFound('Table not found');
    return table;
  }

  /** A new order with the next number of its trading day, on a free table or on none; its `order.opened` is emitted. */
  async function openOrder(
    w: Writer,
    claims: StaffClaims,
    b: Pick<z.infer<typeof createOrderSchema>, 'id' | 'tableId' | 'covers' | 'note'> & {
      customerId?: string | null;
      delivery?: Delivery | null | undefined;
      type: OrderType;
    },
    { at: now, receivedAt }: { at: Date; receivedAt: Date },
  ): Promise<OrderState> {
    const { identity, snapshot } = auth.venue();
    const { location } = snapshot;
    if (b.tableId) {
      const [existing] = await w.db
        .select({ id: liveOrders.id })
        .from(liveOrders)
        .where(and(eq(liveOrders.tableId, b.tableId), eq(liveOrders.status, 'open')));
      if (existing)
        throw new RelayError(409, 'TABLE_OCCUPIED', 'That table already has an open order', {
          orderId: existing.id,
        });
    }
    const day = tradingDay(now, location.timezone, location.dayRolloverHour);
    const [counter] = await w.db
      .insert(orderCounters)
      .values({ locationId: location.id, tradingDay: day, lastNumber: 1 })
      .onConflictDoUpdate({
        target: [orderCounters.locationId, orderCounters.tradingDay],
        set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
      })
      .returning({ n: orderCounters.lastNumber });
    const state: OrderState = {
      id: b.id ?? newId(),
      orgId: identity.orgId,
      businessId: identity.businessId,
      locationId: location.id,
      orderNumber: counter!.n,
      tradingDay: day,
      type: b.type,
      status: 'open',
      tableId: b.tableId ?? null,
      tableArea: snapshot.tables.find((t) => t.id === b.tableId)?.area ?? null,
      covers: b.covers,
      note: b.note ?? null,
      version: 1,
      currency: snapshot.business.currency,
      openedAt: now.toISOString(),
      openedByName: nameOf(claims.mid),
      openedByMembershipId: claims.mid,
      closedAt: null,
      ...(b.customerId ? { customerId: b.customerId } : {}),
      ...(b.delivery ? { delivery: b.delivery } : {}),
      lines: [],
    };
    await w.db.insert(liveOrders).values({
      id: state.id,
      locationId: state.locationId,
      status: state.status,
      tableId: state.tableId,
      tradingDay: day,
      orderNumber: state.orderNumber,
      version: state.version,
      data: state,
      openedAt: now,
      updatedAt: now,
    });
    w.emit({
      type: 'order.opened',
      occurredAt: state.openedAt,
      receivedAt: receivedAt.toISOString(),
      by: actor(claims),
      orderId: state.id,
      version: state.version,
      order: structuredClone(state),
    });
    return state;
  }

  app.post('/api/v1/orders', async (req, reply) => {
    const claims = await auth.pos(req);
    const b = parse(createOrderSchema, req.body);
    checkNewOrder(b);
    here(b.locationId);
    const { identity, snapshot } = auth.venue();
    const queued = req.headers[OCCURRED_AT_HEADER] !== undefined;
    tableFor(b.tableId, queued);
    const order = await store.write(identity, async (w) => {
      if (!queued) await assertNewOrders(w.db, snapshot.location, new Date());
      if (b.id) {
        const [same] = await w.db
          .select({ id: liveOrders.id })
          .from(liveOrders)
          .where(eq(liveOrders.id, b.id));
        await assertNotHeld(w.db, b.id);
        if (same) throw new RelayError(409, 'ORDER_EXISTS', 'An order with that id already exists');
      }
      return orderFor(await openOrder(w, claims, b, eventTime(req)));
    });
    return reply.code(201).send(order);
  });

  /**
   * A whole new order in one go: opened, its items sent to the kitchen, its discount given; all or nothing, and once.
   * One taken while the tablet was cut off comes without its discount (that follows by itself, like on any offline
   * order), and keeps the day and the table it was taken for.
   */
  app.post('/api/v1/orders/place', async (req, reply) => {
    const claims = await auth.pos(req);
    const b = parse(placeOrderSchema, req.body);
    checkNewOrder(b);
    here(b.locationId);
    const { identity, snapshot } = auth.venue();
    const queued = req.headers[OCCURRED_AT_HEADER] !== undefined;
    /** This very request made an order before (a second tap, a lost answer): that order. */
    const before = async (db: RelayDb) => {
      const state = await stateToChange(db, b.id);
      if (!state) return null;
      const order = orderFor(state, (await moneyOf(db, [state.id])).get(state.id));
      if (!samePlacement(order, b)) throw placedAlready(order);
      return order;
    };
    const there = await store.read(before);
    if (there) return reply.code(200).send(there);
    tableFor(b.tableId, queued);
    const approver = b.discount?.approval
      ? await auth.authorise(claims, 'orders:discount', b.discount.approval)
      : null;
    const { order, again } = await store.write(identity, async (w) => {
      const same = await before(w.db);
      if (same) return { order: same, again: true };
      if (!queued) await assertNewOrders(w.db, snapshot.location, new Date());
      const time = eventTime(req);
      const menu = menuForSale(
        snapshot.menu,
        snapshot.unavailableItemIds,
        await localAvailability(w.db),
      );
      const names = new Map(
        snapshot.menu.categories.flatMap((c) => c.items.map((i) => [i.id, i.name])),
      );
      const lines = placedLines(menu, b.lines, {
        nameOf: (id) => names.get(id) ?? null,
        samePrices: !queued,
      });
      const state = await openOrder(
        w,
        claims,
        {
          ...b,
          note: null,
          customerId: b.customerId ? auth.hq.customers.customer(b.customerId).id : null,
        },
        time,
      );
      const emit = (type: OrderEventType, extra: object = {}) => {
        state.version += 1;
        w.emit({
          ...extra,
          type,
          occurredAt: time.at.toISOString(),
          receivedAt: time.receivedAt.toISOString(),
          by: actor(claims),
          orderId: state.id,
          version: state.version,
          order: structuredClone(state),
        });
      };
      state.lines = lines.map((l) => ({
        ...l,
        revenueAccountId: snapshot.revenueAccounts[l.menuItemId!] ?? null,
        createdAt: time.at.toISOString(),
        voidedAt: null,
      }));
      emit('order.sent', { tickets: await sendPending(w.db, state, time.at) });
      if (b.discount) {
        const plan = discountPlan(state, false, b.discount, {
          manager: approver !== null || claims.perms.includes('orders:discount'),
          name: nameOf(claims.mid),
          approvedByName: approver?.name ?? null,
          at: time.at,
        });
        state.discount = plan.given;
        emit('order.discounted', {
          lineIds: [],
          reason: b.discount.reason ?? undefined,
          approvedByName: approver?.name ?? null,
          approvedBy: approver,
        });
      }
      await saveState(w.db, state);
      const made = orderFor(state);
      if (!queued) checkPlacedTotal(made, b.totalMinor);
      return { order: made, again: false };
    });
    if (!again) printing?.kick();
    return reply.code(again ? 200 : 201).send(order);
  });

  app.get('/api/v1/orders/:id', async (req) => {
    await auth.pos(req);
    const { id } = parse(idParam, req.params);
    return store.read(async (db) => {
      const hold = await holdOf(db, id);
      const live = await loadState(db, id);
      // Not compared yet, or Tably does not have it: this PC's own, to look at.
      const kept = hold && !live ? await heldBillOf(db, id) : null;
      const state = live ?? kept?.order;
      if (!state || state.locationId !== auth.venue().identity.locationId)
        throw notFound('Order not found');
      const order = orderFor(state, kept?.payments ?? (await moneyOf(db, [id])).get(id));
      return hold ? { ...order, hold } : order;
    });
  });

  app.patch('/api/v1/orders/:id', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(updateOrderSchema, req.body);
    const { version: _v, billRequested: _b, ...others } = b;
    // Any colleague may note that the guests asked for the bill.
    const anyWaiter = Object.values(others).every((v) => v === undefined);
    const change = async (state: OrderState, time: { at: Date }) => {
      if (b.split !== undefined)
        state.splitAt = b.split ? (state.splitAt ?? time.at.toISOString()) : null;
      if (b.covers !== undefined) state.covers = b.covers;
      if (b.note !== undefined) state.note = b.note;
      if (b.customerId !== undefined)
        state.customerId = b.customerId ? auth.hq.customers.customer(b.customerId).id : null;
      if (b.billRequested !== undefined)
        state.billRequestedAt = b.billRequested
          ? (state.billRequestedAt ?? time.at.toISOString())
          : null;
      if (b.delivery) {
        checkDelivery(state.type, b.delivery);
        state.delivery = b.delivery;
      }
    };
    return mutate(
      req,
      claims,
      id,
      b.version,
      'order.updated',
      (state, _w, _money, time) => change(state, time),
      { anyWaiter },
    );
  });

  app.post('/api/v1/orders/:id/lines', async (req, reply) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(addLineSchema, req.body);
    const order = await mutate(
      req,
      claims,
      id,
      b.version,
      'order.items_added',
      async (state, w, _money, time) => {
        // Price and availability come from the menu as this location sells it, never from the client.
        const { snapshot } = auth.venue();
        const menu = menuForSale(
          snapshot.menu,
          snapshot.unavailableItemIds,
          await localAvailability(w.db),
        );
        const item = findMenuItem(menu, b.menuItemId);
        const { unitPriceMinor, modifiers } = priceLine(item, b.modifierOptionIds);
        const tax = snapshot.menu.taxCategories.find((t) => t.id === item.taxCategoryId);
        if (!tax)
          throw new RelayError(400, 'ITEM_UNAVAILABLE', 'That item is not on the menu here');
        if (b.lineId && state.lines.some((l) => l.id === b.lineId))
          throw new RelayError(409, 'LINE_EXISTS', 'A line with that id already exists');
        const line: RelayLine = {
          id: b.lineId ?? newId(),
          menuItemId: item.id,
          name: item.name,
          quantity: b.quantity,
          unitPriceMinor,
          taxRatePpm: tax.ratePpm,
          seat: b.seat ?? null,
          course: b.course,
          note: b.note ?? null,
          modifiers,
          status: 'pending',
          stationId: item.stationId,
          ticketId: null,
          sentAt: null,
          voidReason: null,
          voidedByName: null,
          voidApprovedByName: null,
          alcohol: isAlcohol(menu, item.id),
          revenueAccountId: snapshot.revenueAccounts[item.id] ?? null,
          createdAt: time.at.toISOString(),
          voidedAt: null,
        };
        state.lines.push(line);
        state.billRequestedAt = null;
        return { lineIds: [line.id] };
      },
    );
    return reply.code(201).send(order);
  });

  app.patch('/api/v1/orders/:id/lines/:lineId', async (req) => {
    const claims = await auth.pos(req);
    const { id, lineId } = parse(lineParam, req.params);
    const { version, ...fields } = parse(updateLineSchema, req.body);
    return mutate(req, claims, id, version, 'order.line_changed', async (state) => {
      const line = findLine(state, lineId);
      checkEditable(line);
      if (fields.quantity !== undefined) line.quantity = fields.quantity;
      if (fields.seat !== undefined) line.seat = fields.seat;
      if (fields.course !== undefined) line.course = fields.course;
      if (fields.note !== undefined) line.note = fields.note;
      return { lineIds: [line.id] };
    });
  });

  app.delete('/api/v1/orders/:id/lines/:lineId', async (req) => {
    const claims = await auth.pos(req);
    const { id, lineId } = parse(lineParam, req.params);
    const q = parse(removeLineQuerySchema, req.query);
    return mutate(req, claims, id, q.version, 'order.items_removed', async (state, w) => {
      const line = findLine(state, lineId);
      if (removalOf(line) === 'delete') {
        state.lines = state.lines.filter((l) => l.id !== line.id);
        return { lineIds: [line.id] };
      }
      if (!claims.perms.includes('orders:void'))
        throw new RelayError(
          403,
          'MISSING_PERMISSION',
          'A manager must void items already sent to the kitchen',
        );
      const reason = requireReason(q.reason);
      const tickets = await voidLine(w.db, state, line, claims, { reason });
      return { type: 'order.line_voided', lineIds: [line.id], reason, tickets };
    });
  });

  /** The kitchen has one item less to make: its ticket may be done now. */
  function voidLine(
    db: RelayDb,
    state: OrderState,
    line: RelayLine,
    claims: StaffClaims,
    {
      reason,
      approvedBy = null,
      askedBy = null,
    }: { reason: string; approvedBy?: string | null; askedBy?: string | null | undefined },
  ): Promise<KitchenTicketState[]> {
    const now = new Date().toISOString();
    const who = nameOf(claims.mid);
    Object.assign(line, {
      status: 'void',
      voidReason: reason,
      voidedAt: now,
      voidedByName: who,
      voidApprovedByName: approvedBy,
      voidAskedByName: askedBy,
      kitchen: voidedKitchen(line, who, now),
    });
    return settleTickets(db, state, [line.ticketId]);
  }

  /** Everything on the order that is not sent yet becomes sent: one kitchen ticket per station, printed too. */
  async function sendPending(db: RelayDb, state: OrderState, now: Date) {
    const tickets: KitchenTicketState[] = [];
    for (const { stationId, lineIds } of ticketsToSend(state.lines)) {
      const ticket: KitchenTicketState = {
        id: newId(),
        orderId: state.id,
        locationId: state.locationId,
        stationId,
        status: 'new',
        sentAt: now.toISOString(),
        doneAt: null,
      };
      await db.insert(liveTickets).values({ ...ticket, sentAt: now, doneAt: null, bumpedAt: null });
      for (const line of state.lines.filter((l) => lineIds.includes(l.id)))
        Object.assign(line, { status: 'sent', sentAt: ticket.sentAt, ticketId: ticket.id });
      tickets.push(ticket);
    }
    // Printed tickets commit with the send: a printer that is off prints them when it is back (printing.ts).
    const { snapshot } = auth.venue();
    await queueKitchenTickets(
      db,
      tickets.map((t) => kitchenTicketOf(t, state, (tid) => (tid ? tableName(tid) : null))),
      {
        stations: snapshot.menu.stations,
        courseNames: snapshot.menu.courseNames,
        timezone: snapshot.location.timezone,
      },
    );
    return tickets;
  }

  app.post('/api/v1/orders/:id/send', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(sendOrderSchema, req.body ?? {});
    let tickets: KitchenTicketState[] = [];
    const order = await mutate(
      req,
      claims,
      id,
      b.version,
      'order.sent',
      async (state, w, _money, time) => {
        tickets = await sendPending(w.db, state, time.at);
        return { tickets };
      },
    );
    printing?.kick();
    return { order, ticketIds: tickets.map((t) => t.id) };
  });

  app.post('/api/v1/orders/:id/cancel', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(sendOrderSchema, req.body ?? {});
    return mutate(req, claims, id, b.version, 'order.cancelled', async (state, _w, money, time) => {
      const { needsVoidPermission } = checkCancel({
        hasPayments: money.length > 0,
        hasSent: state.lines.some((l) => l.status === 'sent'),
      });
      if (needsVoidPermission && !claims.perms.includes('orders:void'))
        throw new RelayError(
          403,
          'MISSING_PERMISSION',
          'A manager must cancel an order already sent to the kitchen',
        );
      state.lines = state.lines.filter((l) => l.status !== 'pending');
      state.status = 'void';
      state.closedAt = time.at.toISOString();
    });
  });

  app.post('/api/v1/orders/:id/lines/:lineId/void', async (req) => {
    const claims = await auth.pos(req);
    const { id, lineId } = parse(lineParam, req.params);
    const b = parse(voidLineSchema, req.body);
    await mayChange(req, claims, id);
    const { askId } = b;
    // The kitchen's word is enough for the item it asked about, while it asks.
    const approver = askId ? null : await auth.authorise(claims, 'orders:void', b.approval);
    const approvedBy = approver?.name ?? null;
    return mutate(
      req,
      claims,
      id,
      b.version,
      'order.line_voided',
      async (state, w) => {
        const line = findLine(state, lineId);
        const ask = askId ? askForVoid(line, askId) : null;
        checkVoidable(line);
        const reason = ask?.reason ?? requireReason(b.reason);
        const tickets = await voidLine(w.db, state, line, claims, {
          reason,
          approvedBy,
          askedBy: ask?.byName,
        });
        return {
          lineIds: [line.id],
          reason,
          approvedByName: approvedBy,
          approvedBy: approver,
          tickets,
        };
      },
      {
        already: (state) =>
          askId !== undefined && askForVoid(findLine(state, lineId), askId) === null,
      },
    );
  });

  // ─── complimentary (the cloud posts what a bill closed like this comes to) ──

  /** Close a bill nothing is left to pay on. */
  function closeFree(state: OrderState, money: StoredPayment[], at: Date) {
    checkCloseFree(orderFor(state, money));
    state.status = 'paid';
    state.closedAt = at.toISOString();
  }

  /** What a refused free item or bill was, and what the guest still owes for it, with tax. */
  async function compFacts(
    db: RelayDb,
    id: string,
    b: { lines?: { lineId: string; quantity: number }[]; reason: string },
  ): Promise<AlertFacts> {
    const state = await loadState(db, id);
    const line = (lineId: string) => state?.lines.find((l) => l.id === lineId);
    let amountMinor: number | null = null;
    if (state)
      try {
        const money = (await moneyOf(db, [id])).get(id) ?? [];
        const plan = planComp({ lines: state.lines, hasPayments: money.length > 0 }, b.lines, {
          reason: b.reason,
          at: new Date().toISOString(),
          byName: '',
          approvedByName: null,
        });
        const comps = new Map(plan.lines.map((l) => [l.lineId, l.comps]));
        const free = {
          ...state,
          lines: state.lines.map((l) => ({ ...l, comps: comps.get(l.id) ?? l.comps })),
        };
        amountMinor =
          orderFor(state, money).totalMinor - orderOf(free, tableName, money).totalMinor;
      } catch {
        // The bill changed since: it could not have been given either way.
      }
    return {
      kind: 'comp',
      orderId: id,
      orderNumber: state?.orderNumber ?? null,
      tableName: state?.tableId ? tableName(state.tableId) : null,
      orderType: state?.type ?? null,
      amountMinor,
      what: b.lines
        ? b.lines
            .map((l) => `${l.quantity} × ${line(l.lineId)?.name ?? 'item'}`)
            .join(', ')
            .slice(0, 500)
        : 'the whole bill',
      reason: b.reason,
    };
  }

  app.post('/api/v1/orders/:id/comps', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(compOrderSchema, req.body);
    await mayChange(req, claims, id);
    const approver = await authoriseQueued(
      { auth, store },
      req,
      claims,
      'orders:void',
      b.approval,
      (db) => compFacts(db, id, b),
    );
    const approvedByName = approver?.name ?? null;
    return mutate(req, claims, id, b.version, 'order.comped', async (state, _w, money, time) => {
      const plan = planComp({ lines: state.lines, hasPayments: money.length > 0 }, b.lines, {
        reason: b.reason,
        at: time.at.toISOString(),
        byName: nameOf(claims.mid),
        approvedByName,
      });
      for (const l of plan.lines) findLine(state, l.lineId).comps = l.comps;
      if (plan.closes) closeFree(state, money, time.at);
      return {
        lineIds: plan.lines.map((l) => l.lineId),
        reason: b.reason,
        approvedByName,
        approvedBy: approver,
      };
    });
  });

  app.post('/api/v1/orders/:id/lines/:lineId/uncomp', async (req) => {
    const claims = await auth.pos(req);
    const { id, lineId } = parse(lineParam, req.params);
    const b = parse(uncompLineSchema, req.body ?? {});
    return mutate(req, claims, id, b.version, 'order.uncomped', async (state) => {
      const line = findLine(state, lineId);
      checkUncomp(line);
      line.comps = [];
      return { lineIds: [line.id] };
    });
  });

  // ─── discounts ────────────────────────────────────────────────────────────

  /** The discount asked for on this bill, checked against HQ's list and the staff limit in this Relay's copy. */
  function discountPlan(
    state: OrderState,
    hasPayments: boolean,
    b: Pick<GiveDiscount, 'lineId' | 'discountId' | 'kind' | 'value' | 'reason'>,
    by: { manager: boolean; name: string; approvedByName: string | null; at: Date },
  ) {
    const { menu } = auth.venue().snapshot;
    return planDiscount(
      {
        lines: state.lines,
        discount: state.discount,
        hasPayments,
        billRequested: Boolean(state.billRequestedAt),
      },
      b.lineId ?? null,
      {
        ...findDiscount(menu, b, OTHER_DISCOUNT),
        id: newId(),
        reason: b.reason ?? null,
        at: by.at.toISOString(),
        byName: by.name,
        approvedByName: by.approvedByName,
      },
      { manager: by.manager, limit: menu.discounts?.limit ?? DEFAULT_DISCOUNT_LIMIT },
    );
  }

  /** What a refused discount was, and what it would have taken off, before tax. */
  async function discountFacts(db: RelayDb, id: string, b: GiveDiscount): Promise<AlertFacts> {
    const state = await loadState(db, id);
    let amountMinor: number | null = null;
    let name = OTHER_DISCOUNT;
    if (state)
      try {
        const money = (await moneyOf(db, [id])).get(id) ?? [];
        const plan = discountPlan(state, money.length > 0, b, {
          manager: true,
          name: '-',
          approvedByName: null,
          at: new Date(),
        });
        amountMinor = plan.amountMinor;
        name = discountLabel(plan.given);
      } catch {
        // The bill or the list changed since: it could not have been given either way.
      }
    const line = b.lineId ? state?.lines.find((l) => l.id === b.lineId) : null;
    return {
      kind: 'discount',
      orderId: id,
      orderNumber: state?.orderNumber ?? null,
      tableName: state?.tableId ? tableName(state.tableId) : null,
      orderType: state?.type ?? null,
      amountMinor,
      what: `${name} off ${b.lineId ? (line?.name ?? 'an item') : 'the whole bill'}`.slice(0, 500),
      reason: b.reason ?? '',
    };
  }

  app.post('/api/v1/orders/:id/discount', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(giveDiscountSchema, req.body);
    await mayChange(req, claims, id);
    // A PIN is asked for only above the limit, so without one the rule in `discountPlan` decides.
    const approver =
      b.approval || req.sealedApproval
        ? await authoriseQueued({ auth, store }, req, claims, 'orders:discount', b.approval, (db) =>
            discountFacts(db, id, b),
          )
        : null;
    const approvedByName = approver?.name ?? null;
    return mutate(
      req,
      claims,
      id,
      b.version,
      'order.discounted',
      async (state, _w, money, time) => {
        const plan = discountPlan(state, money.length > 0, b, {
          manager: approver !== null || claims.perms.includes('orders:discount'),
          name: nameOf(claims.mid),
          approvedByName,
          at: time.at,
        });
        if (plan.lineId) {
          const line = findLine(state, plan.lineId);
          line.carried = withoutCarried(line, 'item');
          line.discount = plan.given;
        } else {
          for (const l of state.lines) l.carried = withoutCarried(l, 'bill');
          state.discount = plan.given;
        }
        return {
          lineIds: plan.lineId ? [plan.lineId] : [],
          reason: b.reason ?? undefined,
          approvedByName,
          approvedBy: approver,
        };
      },
    );
  });

  app.post('/api/v1/orders/:id/discount/remove', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(removeDiscountSchema, req.body ?? {});
    return mutate(req, claims, id, b.version, 'order.undiscounted', async (state, _w, money) => {
      const lineId = b.lineId ?? null;
      checkRemoveDiscount({ ...state, hasPayments: money.length > 0 }, lineId);
      if (lineId) {
        const line = findLine(state, lineId);
        line.carried = withoutCarried(line, 'item');
        line.discount = null;
      } else {
        for (const l of state.lines) l.carried = withoutCarried(l, 'bill');
        state.discount = null;
      }
      return { lineIds: lineId ? [lineId] : [] };
    });
  });

  app.post('/api/v1/orders/:id/close', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(closeFreeSchema, req.body ?? {});
    return mutate(req, claims, id, b.version, 'order.closed', async (state, _w, money, time) =>
      closeFree(state, money, time.at),
    );
  });

  // ─── closed bills, payments, receipts and refunds ─────────────────────────

  app.get('/api/v1/locations/:locationId/orders', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const { location } = auth.venue().snapshot;
    const day = tradingDay(new Date(), location.timezone, location.dayRolloverHour);
    return store.read(async (db) => {
      const rows = await db
        .select()
        .from(liveOrders)
        .where(and(eq(liveOrders.tradingDay, day), eq(liveOrders.status, 'paid')))
        .orderBy(desc(liveOrders.updatedAt));
      const money = await moneyOf(
        db,
        rows.map((r) => r.id),
      );
      return {
        day,
        orders: rows.map((r) => withoutContact(orderFor(r.data as OrderState, money.get(r.id)))),
      };
    });
  });

  app.get('/api/v1/locations/:locationId/customers', async (req) => {
    const claims = await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const query = parse(posCustomerQuerySchema, req.query);
    const { location } = auth.venue().snapshot;
    const showsStaff = claims.perms.includes('customers:manage');
    return {
      customers: await store.read((db) => auth.hq.customers.find(db, query, location, showsStaff)),
    };
  });

  /** Added here, also without internet; the cloud gets them as an event. An account is only ever opened in HQ. */
  app.post('/api/v1/locations/:locationId/customers', async (req, reply): Promise<TillCustomer> => {
    const claims = await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const b = parse(tillCustomerInputSchema, req.body);
    const { customers } = auth.hq;
    const { location } = auth.venue().snapshot;
    const added = { id: b.id, name: b.name, phone: b.phone };
    const out = await store.write(auth.venue().identity, async (w) => {
      const had = customers.sameAs(b);
      if (had)
        return {
          existing: had.id !== b.id,
          customer: { ...had, credit: await customers.credit(w.db, had.id, location) },
        };
      w.emit({
        type: 'customer.added',
        occurredAt: new Date().toISOString(),
        by: actor(claims),
        customer: added,
      });
      return {
        existing: false,
        customer: {
          id: b.id,
          name: b.name,
          isCompany: false,
          phoneEnd: phoneEndOf(b.phone),
          credit: null,
        },
      };
    });
    if (out.customer.id === b.id && !customers.nameOf(b.id)) customers.learn(added);
    void reply.code(out.existing ? 200 : 201);
    return out;
  });

  app.post('/api/v1/orders/:id/payments', async (req, reply) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(takePaymentSchema, req.body);
    await mayChange(req, claims, id);
    auth.takesPayments(claims);
    const { identity, snapshot } = auth.venue();
    const { customers } = auth.hq;
    // Checked before the change (the PIN takes its own turn); without a PIN `checkCredit` says whether one is needed.
    const approver =
      b.method === 'account' && b.approval
        ? await auth.authorise(
            claims,
            'customers:manage',
            b.approval,
            // A manager's own bill needs another one, although they may approve everybody else's.
            customers.isOwn(b.customerId, claims.mid),
          )
        : null;
    const result = await store.write(identity, async (w) => {
      const state = await stateToChange(w.db, id);
      if (!state || state.locationId !== identity.locationId) throw notFound('Order not found');
      checkChange(state, b.version);
      await guardWaiter(w.db, auth.venue(), claims, state, new Date());
      const money = (await moneyOf(w.db, [state.id])).get(state.id) ?? [];
      const plan = checkPayment(orderFor(state, money), b);
      const customerId = b.method === 'account' ? b.customerId : null;
      const onStaffAccount = customerId !== null && customers.isStaff(customerId);
      if (customerId) {
        checkCredit(
          await customers.credit(w.db, customerId, snapshot.location),
          b.amountMinor,
          customers.approverOf(customerId, claims, approver),
        );
        // Whose bill it is, unless staff already said so. A colleague is no customer.
        if (!onStaffAccount) state.customerId ??= customerId;
      }
      const now = new Date();
      const payment: PaymentRecord = {
        id: newId(),
        kind: 'payment',
        method: b.method,
        amountMinor: b.amountMinor,
        tipMinor: b.tipMinor,
        tenderedMinor: b.method === 'cash' ? b.tenderedMinor : null,
        changeMinor: plan.changeMinor,
        reference: b.method === 'card' ? b.reference || null : null,
        label: b.label ?? null,
        shiftId: await drawerFor(w.db, b.method),
        takenByMembershipId: claims.mid,
        takenByName: nameOf(claims.mid),
        reason: null,
        // On a staff account somebody always approved it: whoever took it, when it needed no PIN.
        approvedByName: approver?.name ?? (onStaffAccount ? nameOf(claims.mid) : null),
        customerId,
        toCheck: waitsForCheck(snapshot.menu.checkPayments, claims.perms),
        createdAt: now.toISOString(),
      };
      await w.db.insert(livePayments).values({
        id: payment.id,
        orderId: state.id,
        shiftId: payment.shiftId,
        kind: payment.kind,
        method: payment.method,
        amountMinor: payment.amountMinor,
        tipMinor: payment.tipMinor,
        data: payment,
        lines: null,
        createdAt: now,
      });
      state.version += 1;
      // Paid in full: the bill closes and its table is free (the cloud posts the sale).
      if (plan.closesOrder) {
        state.status = 'paid';
        state.closedAt = payment.createdAt;
      }
      await saveState(w.db, state);
      w.emit({
        type: 'payment.captured',
        occurredAt: payment.createdAt,
        by: actor(claims),
        ...(approver ? { approvedBy: approver } : {}),
        orderId: state.id,
        version: state.version,
        order: state,
        payment,
      });
      return {
        order: orderFor(state, [...money, { record: payment, lines: [] }]),
        payment: paymentDto(payment, auth.hq.customers.nameOf),
      };
    });
    return reply.code(201).send(result);
  });
  app.post('/api/v1/orders/:id/refunds', async (req, reply) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(refundSchema, req.body);
    await store.read((db) => assertNotHeld(db, id));
    // Checked before the change: the approver's PIN check takes its own turn.
    const approver = await auth.authorise(claims, 'payments:refund', b.approval);
    const approvedBy = approver?.name ?? null;
    const { identity } = auth.venue();
    const result = await store.write(identity, async (w) => {
      const state = await stateToChange(w.db, id);
      if (!state || state.locationId !== identity.locationId) throw notFound('Order not found');
      const money = (await moneyOf(w.db, [state.id])).get(state.id) ?? [];
      const plan = planRefund(orderFor(state, money), b, priorRefunds(money));
      const now = new Date();
      const given: { record: PaymentRecord; lines: RefundLineRecord[] }[] = [];
      // One payment record, and one event, for each way it goes back (like the cloud's route).
      for (const t of refundTenders(orderFor(state, money), plan, b)) {
        if (t.customerId)
          auth.hq.customers.assertNotOwn(
            t.customerId,
            [claims.mid, approver?.membershipId],
            'refunds a bill to',
          );
        const refund: PaymentRecord = {
          id: newId(),
          kind: 'refund',
          method: t.method,
          amountMinor: t.amountMinor,
          tipMinor: t.tipMinor,
          tenderedMinor: null,
          changeMinor: 0,
          reference: t.method === 'card' ? b.reference || null : null,
          label: plan.label,
          shiftId: await drawerFor(w.db, t.method),
          takenByMembershipId: claims.mid,
          takenByName: nameOf(claims.mid),
          reason: b.reason,
          approvedByName: approvedBy,
          customerId: t.customerId,
          createdAt: now.toISOString(),
        };
        const lines: RefundLineRecord[] = t.parts.map((p) => ({
          orderLineId: p.line.id,
          quantity: p.quantity,
          netMinor: p.netMinor,
          taxMinor: p.taxMinor,
          discountMinor: p.discountMinor,
        }));
        await w.db.insert(livePayments).values({
          id: refund.id,
          orderId: state.id,
          shiftId: refund.shiftId,
          kind: refund.kind,
          method: refund.method,
          amountMinor: refund.amountMinor,
          tipMinor: refund.tipMinor,
          data: refund,
          lines,
          createdAt: now,
        });
        state.version += 1;
        await saveState(w.db, state);
        // The cloud posts the reversing entry, dated the day of the refund.
        w.emit({
          type: 'refund.issued',
          occurredAt: refund.createdAt,
          by: actor(claims),
          approvedBy: approver,
          orderId: state.id,
          version: state.version,
          order: state,
          refund,
          lines,
        });
        given.push({ record: refund, lines });
      }
      const refunds = given.map((g) => paymentDto(g.record, auth.hq.customers.nameOf));
      // What the kitchen could not make, and is paid back in full, it has no longer to make.
      const back = orderFor(state, [...money, ...given]).lines;
      const after = await saveItems(
        w,
        state,
        refundedAsks(
          back,
          new Map(back.map((l) => [l.id, l.refundedQuantity])),
          nameOf(claims.mid),
          now.toISOString(),
        ),
        actor(claims),
        now,
      );
      return {
        order: orderFor(after, [...money, ...given]),
        refund: refunds[0],
        refunds,
      };
    });
    return reply.code(201).send(result);
  });
  async function receiptFor(db: RelayDb, id: string): Promise<Receipt> {
    const { snapshot, identity } = auth.venue();
    const state = await loadState(db, id);
    if (!state || state.locationId !== identity.locationId) throw notFound('Order not found');
    const order = orderFor(state, (await moneyOf(db, [id])).get(id));
    return receiptOf(order, {
      businessName: snapshot.business.name,
      legalName: snapshot.business.legalName,
      taxNumber: snapshot.business.taxId,
      locationName: snapshot.location.name,
      address: snapshot.location.address,
      timezone: snapshot.location.timezone,
      settings: snapshot.receipt,
      second: await receiptRate(db, auth.venue(), id),
    });
  }

  app.get('/api/v1/orders/:id/receipt', async (req): Promise<Receipt> => {
    await auth.pos(req);
    const { id } = parse(idParam, req.params);
    return store.read((db) => receiptFor(db, id));
  });

  /**
   * The first print of a paid receipt is remembered, with its id: a request sent again is still the first. Whether this print
   * is a copy. The bill itself does not change, so its version stays.
   */
  async function isCopy(
    w: Writer,
    claims: StaffClaims,
    id: string,
    printId: string = newId(),
  ): Promise<boolean> {
    const state = await loadState(w.db, id);
    if (state?.status !== 'paid') return false;
    if (state.receiptPrintedAt) return state.receiptPrintId !== printId;
    const at = new Date().toISOString();
    await w.db
      .update(liveOrders)
      .set({ data: { ...state, receiptPrintedAt: at, receiptPrintId: printId } })
      .where(eq(liveOrders.id, id));
    w.emit({ type: 'receipt.printed', occurredAt: at, by: actor(claims), orderId: id, printId });
    return false;
  }

  /** Before a browser prints it: the bill keeps the second currency's rate it is first printed with. */
  app.post('/api/v1/orders/:id/receipt/printing', async (req): Promise<Receipt> => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const { printId } = parse(receiptPrintingSchema, req.body ?? {});
    const venue = auth.venue();
    return store.write(venue.identity, async (w) => {
      await assertNotHeld(w.db, id);
      const { totalMinor } = await receiptFor(w.db, id);
      await keepReceiptRate(w, venue, { orderId: id, totalMinor }, actor(claims));
      const copy = await isCopy(w, claims, id, printId);
      return { ...(await receiptFor(w.db, id)), copy };
    });
  });

  /** A kitchen ticket printed again: changes nothing on the order, and is recorded with the print job. */
  app.post('/api/v1/orders/:id/tickets/:ticketId/reprint', async (req): Promise<ReprintResult> => {
    const claims = await auth.pos(req);
    const device = await auth.device(req);
    const { id, ticketId } = parse(ticketParam, req.params);
    const { reason } = parse(reprintInputSchema, req.body);
    const venue = auth.venue();
    const result = await store.write(venue.identity, async (w) => {
      await assertHere(w.db, id);
      return reprintTicket(
        w,
        venue,
        { orderId: id, ticketId },
        { by: actor(claims), reason, source: 'till', tabletName: device.name, at: new Date() },
        printing?.clock() ?? new Date(),
      );
    });
    printing?.kick();
    return result;
  });

  /**
   * The terminal's Print button on a Relay: the receipt goes to a receipt printer on the LAN (the one asked for,
   * else the first set up for receipts). 409 NO_RECEIPT_PRINTER when there is none: the terminal then uses the
   * browser's print. A change with a command id, so a retried tap prints once.
   */
  app.post('/api/v1/orders/:id/receipt/print', async (req): Promise<PrintQueued> => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(printReceiptSchema, req.body ?? {});
    const venue = auth.venue();
    const { identity, snapshot } = venue;
    const queued = await store.write(identity, async (w) => {
      await assertNotHeld(w.db, id);
      const { totalMinor } = await receiptFor(w.db, id);
      await keepReceiptRate(w, venue, { orderId: id, totalMinor }, actor(claims));
      const copy = await isCopy(w, claims, id, b.printId);
      const receipt = { ...(await receiptFor(w.db, id)), copy };
      const all = await w.db.select().from(schema.printers).orderBy(schema.printers.name);
      const printer = b.printerId
        ? all.find((p) => p.id === b.printerId)
        : all.find((p) => p.receipts);
      if (!printer)
        throw new RelayError(
          b.printerId ? 404 : 409,
          b.printerId ? 'NOT_FOUND' : 'NO_RECEIPT_PRINTER',
          b.printerId ? 'Printer not found' : 'No receipt printer is set up on this Relay',
        );
      const jobIds = await queuePrints(w.db, [
        {
          printerId: printer.id,
          kind: 'receipt',
          ref: id,
          title: `${unpaidMark(receipt) ? 'Bill' : 'Receipt'} #${receipt.orderNumber}`,
          data: receiptLayout(receipt, printer.columns, snapshot.receipt?.logo),
        },
      ]);
      return { jobIds, printers: [printer.name] };
    });
    printing?.kick();
    return queued;
  });
}
