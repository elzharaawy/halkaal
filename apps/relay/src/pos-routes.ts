import { schema } from '@tably/db/sqlite';
import {
  addLineSchema,
  createOrderSchema,
  newId,
  pinLoginRequestSchema,
  removeLineQuerySchema,
  sendOrderSchema,
  tradingDay,
  updateLineSchema,
  updateOrderSchema,
  voidLineSchema,
  type Floor,
  type Order,
  type PosMenu,
  type StaffListItem,
  type StaffToken,
  type VenueInfo,
} from '@tably/domain';
import {
  buildOrder,
  checkCancel,
  checkChange,
  checkEditable,
  checkNewOrder,
  checkNotBelowPaid,
  checkVoidable,
  findMenuItem,
  priceLine,
  removalOf,
  requireReason,
  ticketsToSend,
  type EventActor,
  type KitchenTicketState,
  type OrderEventType,
  type OrderState,
  type RelayLine,
} from '@tably/pos-core';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, STAFF_TOKEN_TTL_SECONDS, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import type { Store, Writer } from './store';

const { liveOrders, liveTickets, orderCounters, itemAvailability } = schema;

const idParam = z.object({ id: z.uuid() });
const lineParam = z.object({ id: z.uuid(), lineId: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });

const notFound = (message: string) => new RelayError(404, 'NOT_FOUND', message);

/** The order as the terminal sees it: the same shape and maths as the cloud (pos-core `buildOrder`). */
export function orderOf(state: OrderState, tableName: (id: string) => string | null): Order {
  const { orgId: _o, businessId: _b, openedByMembershipId: _m, lines, ...record } = state;
  const sorted = [...lines].sort(
    (a, b) =>
      a.course - b.course || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  return buildOrder({
    order: record,
    lines: sorted.map(({ revenueAccountId: _r, createdAt: _c, voidedAt: _v, ...line }) => line),
    // Payments move to the Relay with the money slice (plan §10, slice 6).
    payments: [],
    tableName: state.tableId ? tableName(state.tableId) : null,
  });
}

export async function loadState(db: RelayDb, id: string): Promise<OrderState | null> {
  const [row] = await db.select().from(liveOrders).where(eq(liveOrders.id, id));
  return row ? (row.data as OrderState) : null;
}

async function saveState(db: RelayDb, state: OrderState): Promise<void> {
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

/** Items 86'd on this Relay's kitchen screens, which win over the HQ copy. */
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

function parse<T extends z.ZodType>(s: T, value: unknown): z.infer<T> {
  const result = s.safeParse(value);
  if (!result.success)
    throw new RelayError(400, 'VALIDATION_ERROR', 'Request is invalid', result.error.issues);
  return result.data;
}

/**
 * The terminal's API on the Relay (plan §4): the same paths, bodies, answers and errors as the cloud, on
 * SQLite through pos-core, with every change written to the outbox as an event.
 */
export function registerPosRoutes(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  const nameOf = (mid: string) =>
    auth.venue().snapshot.staff.find((m) => m.membershipId === mid)?.displayName ?? 'Staff';
  const tableName = (id: string) =>
    auth.venue().snapshot.tables.find((t) => t.id === id)?.name ?? null;
  const actor = (c: StaffClaims): EventActor => ({
    membershipId: c.mid,
    name: nameOf(c.mid),
    deviceId: c.did,
  });
  const here = (locationId: string) => {
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
  };

  /** Load an open order, check the version, change it, bump the version, save it and emit the event. */
  async function mutate(
    claims: StaffClaims,
    orderId: string,
    version: number | undefined,
    type: OrderEventType,
    change: (
      state: OrderState,
      w: Writer,
    ) => Promise<{
      type?: OrderEventType;
      lineIds?: string[];
      reason?: string;
      approvedByName?: string | null;
      tickets?: KitchenTicketState[];
    } | void>,
  ): Promise<Order> {
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const state = await loadState(w.db, orderId);
      if (!state || state.locationId !== identity.locationId) throw notFound('Order not found');
      checkChange(state, version);
      const extra = (await change(state, w)) ?? {};
      state.version += 1;
      const order = orderOf(state, tableName);
      checkNotBelowPaid(order);
      await saveState(w.db, state);
      w.emit({
        ...extra,
        type: extra.type ?? type,
        occurredAt: new Date().toISOString(),
        by: actor(claims),
        orderId: state.id,
        version: state.version,
        order: state,
      });
      return order;
    });
  }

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
    return {
      staff: auth
        .venue()
        .snapshot.staff.map((m) => ({
          membershipId: m.membershipId,
          displayName: m.displayName,
          role: m.roleKey,
          canApprove: m.permissions.includes('orders:void'),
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
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const { snapshot } = auth.venue();
    const rows = await store.read((db) =>
      db
        .select()
        .from(liveOrders)
        .where(eq(liveOrders.status, 'open'))
        .orderBy(liveOrders.openedAt),
    );
    const open = rows.map((r) => orderOf(r.data as OrderState, tableName));
    const byTable = new Map(open.filter((o) => o.tableId).map((o) => [o.tableId!, o]));
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return {
      tables: snapshot.tables
        .filter((t) => t.isActive)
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
                  allSent: o.lines.length > 0 && o.pendingCount === 0,
                }
              : null,
          };
        }),
      takeaways: open.filter((o) => !o.tableId),
    };
  });

  // ─── orders ───────────────────────────────────────────────────────────────

  app.post('/api/v1/orders', async (req, reply) => {
    const claims = await auth.pos(req);
    const b = parse(createOrderSchema, req.body);
    checkNewOrder(b);
    here(b.locationId);
    const { identity, snapshot } = auth.venue();
    if (b.tableId) {
      const table = snapshot.tables.find((t) => t.id === b.tableId);
      if (!table?.isActive) throw notFound('Table not found');
    }
    const order = await store.write(identity, async (w) => {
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
      const now = new Date();
      const { location } = snapshot;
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
        id: newId(),
        orgId: identity.orgId,
        businessId: identity.businessId,
        locationId: location.id,
        orderNumber: counter!.n,
        tradingDay: day,
        type: b.type,
        status: 'open',
        tableId: b.tableId ?? null,
        covers: b.covers,
        note: b.note ?? null,
        version: 1,
        currency: snapshot.business.currency,
        openedAt: now.toISOString(),
        openedByName: nameOf(claims.mid),
        openedByMembershipId: claims.mid,
        closedAt: null,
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
        by: actor(claims),
        orderId: state.id,
        version: state.version,
        order: state,
      });
      return orderOf(state, tableName);
    });
    return reply.code(201).send(order);
  });

  app.get('/api/v1/orders/:id', async (req) => {
    await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const state = await store.read((db) => loadState(db, id));
    if (!state || state.locationId !== auth.venue().identity.locationId)
      throw notFound('Order not found');
    return orderOf(state, tableName);
  });

  app.patch('/api/v1/orders/:id', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(updateOrderSchema, req.body);
    return mutate(claims, id, b.version, 'order.updated', async (state) => {
      if (b.covers !== undefined) state.covers = b.covers;
      if (b.note !== undefined) state.note = b.note;
    });
  });

  app.post('/api/v1/orders/:id/lines', async (req, reply) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(addLineSchema, req.body);
    const order = await mutate(claims, id, b.version, 'order.items_added', async (state, w) => {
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
      if (!tax) throw new RelayError(400, 'ITEM_UNAVAILABLE', 'That item is not on the menu here');
      const line: RelayLine = {
        id: newId(),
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
        revenueAccountId: snapshot.revenueAccounts[item.id] ?? null,
        createdAt: new Date().toISOString(),
        voidedAt: null,
      };
      state.lines.push(line);
      return { lineIds: [line.id] };
    });
    return reply.code(201).send(order);
  });

  app.patch('/api/v1/orders/:id/lines/:lineId', async (req) => {
    const claims = await auth.pos(req);
    const { id, lineId } = parse(lineParam, req.params);
    const { version, ...fields } = parse(updateLineSchema, req.body);
    return mutate(claims, id, version, 'order.line_changed', async (state) => {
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
    return mutate(claims, id, q.version, 'order.items_removed', async (state) => {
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
      Object.assign(line, {
        status: 'void',
        voidReason: reason,
        voidedAt: new Date().toISOString(),
        voidedByName: nameOf(claims.mid),
      });
      return { type: 'order.line_voided', lineIds: [line.id], reason };
    });
  });

  app.post('/api/v1/orders/:id/send', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(sendOrderSchema, req.body ?? {});
    const tickets: KitchenTicketState[] = [];
    const order = await mutate(claims, id, b.version, 'order.sent', async (state, w) => {
      const now = new Date();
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
        await w.db.insert(liveTickets).values({ ...ticket, sentAt: now, doneAt: null });
        for (const line of state.lines.filter((l) => lineIds.includes(l.id)))
          Object.assign(line, { status: 'sent', sentAt: ticket.sentAt, ticketId: ticket.id });
        tickets.push(ticket);
      }
      return { tickets };
    });
    return { order, ticketIds: tickets.map((t) => t.id) };
  });

  app.post('/api/v1/orders/:id/cancel', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(sendOrderSchema, req.body ?? {});
    return mutate(claims, id, b.version, 'order.cancelled', async (state) => {
      const { needsVoidPermission } = checkCancel({
        hasPayments: false,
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
      state.closedAt = new Date().toISOString();
    });
  });

  app.post('/api/v1/orders/:id/lines/:lineId/void', async (req) => {
    const claims = await auth.pos(req);
    const { id, lineId } = parse(lineParam, req.params);
    const b = parse(voidLineSchema, req.body);
    const approvedBy = await auth.authorise(claims, 'orders:void', b.approval);
    return mutate(claims, id, b.version, 'order.line_voided', async (state) => {
      const line = findLine(state, lineId);
      checkVoidable(line);
      Object.assign(line, {
        status: 'void',
        voidReason: b.reason,
        voidedAt: new Date().toISOString(),
        voidedByName: nameOf(claims.mid),
        voidApprovedByName: approvedBy,
      });
      return { lineIds: [line.id], reason: b.reason, approvedByName: approvedBy };
    });
  });

  // ─── money: moves to the Relay in slice 6 ─────────────────────────────────

  app.get('/api/v1/locations/:locationId/shift', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    return { shift: null };
  });

  app.get('/api/v1/locations/:locationId/orders', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const { location } = auth.venue().snapshot;
    const day = tradingDay(new Date(), location.timezone, location.dayRolloverHour);
    const rows = await store.read((db) =>
      db
        .select()
        .from(liveOrders)
        .where(and(eq(liveOrders.tradingDay, day), eq(liveOrders.status, 'paid')))
        .orderBy(desc(liveOrders.updatedAt)),
    );
    return { day, orders: rows.map((r) => orderOf(r.data as OrderState, tableName)) };
  });

  const notYet = async (req: FastifyRequest) => {
    await auth.pos(req);
    throw new RelayError(
      501,
      'NOT_ON_RELAY_YET',
      'Payments, refunds and the cash drawer are not on the Relay yet',
    );
  };
  app.post('/api/v1/orders/:id/payments', notYet);
  app.post('/api/v1/orders/:id/refunds', notYet);
  app.get('/api/v1/orders/:id/receipt', notYet);
  app.post('/api/v1/locations/:locationId/shifts', notYet);
  app.all('/api/v1/shifts/*', notYet);
}
