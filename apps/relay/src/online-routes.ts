import { schema } from '@tably/db/sqlite';
import {
  ANONYMOUS_GUEST_NOTE,
  GUEST_DATA_RETENTION_DAYS,
  guestFirstName,
  minuteLabel,
  newId,
  notCollectedSchema,
  onlinePauseSchema,
  phoneLabel,
  rejectOnlineOrderSchema,
  tradingDay,
  withoutGuest,
  type NotCollectedResult,
  type OnlineOrder,
  type OnlineOrdersList,
  type Order,
  type RelayOnlineAccepted,
} from '@tably/domain';
import {
  isAlcohol,
  localTime,
  ticketsToSend,
  type EventActor,
  type KitchenTicketState,
  type OrderState,
  type RelayLine,
} from '@tably/pos-core';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import { assertNewOrders } from './cash-control';
import { CloudError } from './cloud';
import type { RelayDb } from './db';
import { moneyOf, orderOf } from './money';
import { parse } from './parse';
import { assertHere, forgetHeldGuests } from './holds';
import { loadState, stateToChange } from './pos-routes';
import { queueKitchenTickets, type PrintService } from './printing';
import type { Store, Writer } from './store';
import { kitchenTicketOf } from './tickets';

const { liveOnlineOrders, liveOrders, liveTickets, orderCounters, printJobs } = schema;

type ClaimRow = typeof liveOnlineOrders.$inferSelect;

/** Signed calls to the cloud's `/relay/online-*` routes (set once paired). */
export interface OnlineLink {
  call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T>;
}

const idParam = z.object({ id: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });

const unreachable = (what = 'Online orders need') =>
  new RelayError(
    503,
    'CLOUD_UNREACHABLE',
    `${what} the internet, and the Relay can't reach Tably right now: try again in a moment`,
  );

/** A refusal from the cloud as the terminal should see it; anything else means the cloud was not reached. */
export function fromCloud(err: unknown, what?: string): RelayError {
  if (err instanceof CloudError && err.status >= 400 && err.status < 500)
    return new RelayError(err.status, err.code, err.message, err.details);
  return unreachable(what);
}
const refused = (err: unknown) =>
  err instanceof CloudError &&
  (err.code === 'ONLINE_ORDER_EXPIRED' ||
    err.code === 'ONLINE_ORDER_DECIDED' ||
    err.code === 'NOT_FOUND');

/** The online orders shown on what the Relay holds: its order's number, paid, and not collected (before they sync). */
export async function overlay(db: RelayDb, list: OnlineOrdersList): Promise<OnlineOrdersList> {
  const ids = list.orders.map((o) => o.id);
  if (ids.length === 0) return list;
  const claims = await db.select().from(liveOnlineOrders).where(inArray(liveOnlineOrders.id, ids));
  const byId = new Map(claims.map((c) => [c.id, c]));
  const orderIds = claims.map((c) => c.orderId);
  const live = orderIds.length
    ? await db
        .select({ id: liveOrders.id, status: liveOrders.status, number: liveOrders.orderNumber })
        .from(liveOrders)
        .where(inArray(liveOrders.id, orderIds))
    : [];
  const liveById = new Map(live.map((o) => [o.id, o]));
  return {
    ...list,
    orders: list.orders.map((o) => {
      const claim = byId.get(o.id);
      const order = claim ? liveById.get(claim.orderId) : undefined;
      if (!claim || !order) return o;
      return {
        ...o,
        orderId: order.id,
        number: order.number,
        paid: order.status === 'paid',
        status: claim.status === 'not_collected' ? 'not_collected' : o.status,
      };
    }),
  };
}

/**
 * Online orders on a Relay location (phase 7 slice 7, pay at pickup), for the terminal: the same paths and answers as
 * the cloud. The list, reject and pause go to the cloud (signed); accepting claims the order in the cloud and then makes
 * the POS order here, so the Relay stays the location's one writer and the cloud stays the one that decides (never
 * after the order expired). `recover()` finishes claims a lost answer or a restart left halfway.
 */
export function registerOnlineRoutes(
  app: FastifyInstance,
  {
    auth,
    store,
    printing,
    link,
  }: { auth: RelayAuth; store: Store; printing?: PrintService; link: () => OnlineLink | null },
) {
  const nameOf = (mid: string) =>
    auth.venue().snapshot.staff.find((m) => m.membershipId === mid)?.displayName ?? 'Staff';
  const here = (locationId: string) => {
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
  };
  const cloud = () => {
    const l = link();
    if (!l) throw new RelayError(503, 'RELAY_NOT_PAIRED', 'This Relay is not paired with Tably');
    return l;
  };
  const claimActor = (c: ClaimRow): EventActor => ({
    membershipId: c.claimedByMembershipId,
    name: c.claimedByName,
    deviceId: c.claimedByDeviceId,
    hqAt: null,
  });

  /** Ask the cloud for this claim (the same order id every time). */
  const claim = (c: ClaimRow) =>
    cloud().call<RelayOnlineAccepted>('POST', `/relay/online-orders/${c.id}/accept`, {
      orderId: c.orderId,
      by: { membershipId: c.claimedByMembershipId, name: c.claimedByName },
    });

  /** Forget a claim the cloud refused (the order expired or was decided elsewhere): nothing was made for it. */
  const drop = (c: ClaimRow) =>
    store.write(
      auth.venue().identity,
      (w) => w.db.delete(liveOnlineOrders).where(eq(liveOnlineOrders.id, c.id)),
      { command: false },
    );

  /**
   * Make the POS order of a claim the cloud confirmed: a takeaway with the lines as priced at checkout, sent to the
   * kitchen (tickets, printing) in one change with its events. Done already: the same order.
   */
  async function make(w: Writer, c: ClaimRow, answer: RelayOnlineAccepted): Promise<OrderState> {
    const existing = await loadState(w.db, c.orderId);
    if (existing) return existing;
    const { identity, snapshot } = auth.venue();
    const { location } = snapshot;
    const now = new Date();
    const at = now.toISOString();
    const day = tradingDay(now, location.timezone, location.dayRolloverHour);
    const [counter] = await w.db
      .insert(orderCounters)
      .values({ locationId: location.id, tradingDay: day, lastNumber: 1 })
      .onConflictDoUpdate({
        target: [orderCounters.locationId, orderCounters.tradingDay],
        set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
      })
      .returning({ n: orderCounters.lastNumber });
    const o = answer.onlineOrder;
    const pickup = new Date(o.pickupAt);
    const note = [
      `Online pickup ${minuteLabel(localTime(pickup, location.timezone).minute)}`,
      `${o.guestName}, ${phoneLabel(o.guestPhone)}`,
      o.note ? `"${o.note}"` : null,
    ]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 500);
    const lines: RelayLine[] = answer.lines.map((l) => ({
      id: newId(),
      menuItemId: l.menuItemId,
      name: l.name,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      taxRatePpm: l.taxRatePpm,
      seat: null,
      course: 1,
      note: l.note,
      modifiers: l.modifiers,
      status: 'pending',
      stationId: l.stationId,
      ticketId: null,
      sentAt: null,
      voidReason: null,
      voidedByName: null,
      voidApprovedByName: null,
      alcohol: l.menuItemId !== null && isAlcohol(auth.venue().snapshot.menu, l.menuItemId),
      revenueAccountId: l.revenueAccountId,
      createdAt: at,
      voidedAt: null,
    }));
    const state: OrderState = {
      id: c.orderId,
      orgId: identity.orgId,
      businessId: identity.businessId,
      locationId: location.id,
      orderNumber: counter!.n,
      tradingDay: day,
      type: 'takeaway',
      status: 'open',
      tableId: null,
      covers: 1,
      note,
      version: 1,
      currency: snapshot.business.currency,
      openedAt: at,
      openedByName: c.claimedByName,
      openedByMembershipId: c.claimedByMembershipId,
      closedAt: null,
      lines,
    };
    await w.db.insert(liveOrders).values({
      id: state.id,
      locationId: state.locationId,
      status: state.status,
      tableId: null,
      tradingDay: day,
      orderNumber: state.orderNumber,
      version: 1,
      data: state,
      openedAt: now,
      updatedAt: now,
    });
    const by = claimActor(c);
    // Events are written when the change commits: the opened order is a copy, as the state goes on to be sent.
    w.emit({
      type: 'order.opened',
      occurredAt: at,
      receivedAt: at,
      by,
      orderId: state.id,
      version: 1,
      order: structuredClone(state),
    });
    const tickets: KitchenTicketState[] = [];
    for (const { stationId, lineIds } of ticketsToSend(state.lines)) {
      const ticket: KitchenTicketState = {
        id: newId(),
        orderId: state.id,
        locationId: state.locationId,
        stationId,
        status: 'new',
        sentAt: at,
        doneAt: null,
      };
      await w.db
        .insert(liveTickets)
        .values({ ...ticket, sentAt: now, doneAt: null, bumpedAt: null });
      for (const line of state.lines.filter((l) => lineIds.includes(l.id)))
        Object.assign(line, { status: 'sent', sentAt: at, ticketId: ticket.id });
      tickets.push(ticket);
    }
    state.version = 2;
    await w.db
      .update(liveOrders)
      .set({ version: 2, data: state, updatedAt: now })
      .where(eq(liveOrders.id, state.id));
    w.emit({
      type: 'order.sent',
      occurredAt: at,
      receivedAt: at,
      by,
      orderId: state.id,
      version: 2,
      order: state,
      tickets,
    });
    const online = { guestName: guestFirstName(o.guestName), pickupAt: o.pickupAt };
    await queueKitchenTickets(
      w.db,
      tickets.map((t) => kitchenTicketOf(t, state, () => null, online, location.timezone)),
      {
        stations: snapshot.menu.stations,
        courseNames: snapshot.menu.courseNames,
        timezone: location.timezone,
      },
    );
    await w.db
      .update(liveOnlineOrders)
      .set({
        status: 'accepted',
        guestName: o.guestName,
        pickupAt: pickup,
        data: answer,
        updatedAt: now,
      })
      .where(eq(liveOnlineOrders.id, c.id));
    return state;
  }

  /** Make the order of a confirmed claim (a change of its own; it emits the order's events). */
  async function finish(c: ClaimRow, answer: RelayOnlineAccepted): Promise<Order> {
    const state = await store.write(auth.venue().identity, (w) => make(w, c, answer));
    printing?.kick();
    return orderOf(
      state,
      () => null,
      (await store.read((db) => moneyOf(db, [state.id]))).get(state.id) ?? [],
      auth.hq.customers.nameOf,
    );
  }

  const withOrder = (o: OnlineOrder, order: Order): OnlineOrder => ({
    ...o,
    orderId: order.id,
    number: order.orderNumber,
  });

  // ─── the list, accept, reject, pause ──────────────────────────────────────

  app.get('/api/v1/locations/:locationId/online-orders', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    let list: OnlineOrdersList;
    try {
      list = await cloud().call<OnlineOrdersList>('GET', '/relay/online-orders');
    } catch (err) {
      throw fromCloud(err);
    }
    return store.read((db) => overlay(db, list));
  });

  app.post('/api/v1/online-orders/:id/accept', async (req: FastifyRequest) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const { identity } = auth.venue();
    // 1. The order id this online order's POS order will have: found (a retry, a second tablet) or reserved now.
    const row = await store.write(
      identity,
      async (w) => {
        const [found] = await w.db
          .select()
          .from(liveOnlineOrders)
          .where(eq(liveOnlineOrders.id, id));
        if (found) return found;
        const now = new Date();
        // Before the cloud is asked: once it has said yes to the guest, the order is made.
        await assertNewOrders(w.db, auth.venue().snapshot.location, now);
        const [made] = await w.db
          .insert(liveOnlineOrders)
          .values({
            id,
            orderId: newId(),
            status: 'claiming',
            claimedByMembershipId: claims.mid,
            claimedByName: nameOf(claims.mid),
            claimedByDeviceId: claims.did,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        return made!;
      },
      { command: false },
    );
    if (row.status !== 'claiming') {
      const state = await store.read(async (db) => {
        await assertHere(db, row.orderId);
        return loadState(db, row.orderId);
      });
      const answer = row.data as RelayOnlineAccepted;
      if (!state) throw unreachable();
      const order = orderOf(
        state,
        () => null,
        (await store.read((db) => moneyOf(db, [state.id]))).get(state.id) ?? [],
        auth.hq.customers.nameOf,
      );
      return { onlineOrder: withOrder(answer.onlineOrder, order), order };
    }
    // 2. The cloud decides (once; never after expiry). 3. The order is made here.
    let answer: RelayOnlineAccepted;
    try {
      answer = await claim(row);
    } catch (err) {
      if (refused(err)) await drop(row);
      throw fromCloud(err);
    }
    const order = await finish(row, answer);
    return { onlineOrder: withOrder(answer.onlineOrder, order), order };
  });

  app.post('/api/v1/online-orders/:id/reject', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(rejectOnlineOrderSchema, req.body);
    try {
      return await cloud().call<OnlineOrder>('POST', `/relay/online-orders/${id}/reject`, {
        reason: b.reason,
        by: { membershipId: claims.mid, name: nameOf(claims.mid) },
      });
    } catch (err) {
      throw fromCloud(err);
    }
  });

  app.post('/api/v1/locations/:locationId/online-pause', async (req) => {
    await auth.pos(req);
    here(parse(locationParam, req.params).locationId);
    const b = parse(onlinePauseSchema, req.body);
    let list: OnlineOrdersList;
    try {
      list = await cloud().call<OnlineOrdersList>('POST', '/relay/online-pause', b);
    } catch (err) {
      throw fromCloud(err);
    }
    return store.read((db) => overlay(db, list));
  });

  // ─── not collected: a change of the Relay's own order, offline too ────────

  app.post('/api/v1/online-orders/:id/not-collected', async (req): Promise<NotCollectedResult> => {
    const claims: StaffClaims = await auth.pos(req);
    const { id } = parse(idParam, req.params);
    const b = parse(notCollectedSchema, req.body);
    const approver = await auth.authorise(claims, 'orders:void', b.approval);
    const approvedBy = approver?.name ?? null;
    const { identity } = auth.venue();
    const who = nameOf(claims.mid);
    return store.write(identity, async (w) => {
      const [c] = await w.db.select().from(liveOnlineOrders).where(eq(liveOnlineOrders.id, id));
      if (c?.status === 'not_collected')
        throw new RelayError(
          409,
          'ONLINE_ORDER_DECIDED',
          'This order was closed as not collected already',
        );
      if (!c || c.status !== 'accepted')
        throw new RelayError(
          409,
          'NOT_ACCEPTED',
          'Only an order accepted on this Relay can be marked not collected',
        );
      const state = await stateToChange(w.db, c.orderId);
      if (!state) throw new RelayError(404, 'NOT_FOUND', 'Order not found');
      const money = (await moneyOf(w.db, [state.id])).get(state.id) ?? [];
      if (state.status === 'paid' || money.length > 0)
        throw new RelayError(409, 'ONLINE_ORDER_PAID', 'This order was paid: it was collected');
      if (state.status !== 'open')
        throw new RelayError(409, 'ORDER_CLOSED', 'This order was closed at the till already');
      const now = new Date().toISOString();
      state.lines = state.lines.filter((l) => l.status !== 'pending');
      for (const line of state.lines)
        if (line.status === 'sent')
          Object.assign(line, {
            status: 'void',
            voidReason: `Not collected: ${b.reason}`.slice(0, 200),
            voidedAt: now,
            voidedByName: who,
            voidApprovedByName: approvedBy,
          });
      state.status = 'void';
      state.closedAt = now;
      state.version += 1;
      await w.db
        .update(liveOrders)
        .set({ status: 'void', version: state.version, data: state, updatedAt: new Date() })
        .where(eq(liveOrders.id, state.id));
      w.emit({
        type: 'order.cancelled',
        occurredAt: now,
        receivedAt: now,
        by: { membershipId: claims.mid, name: who, deviceId: claims.did, hqAt: claims.hq ?? null },
        orderId: state.id,
        version: state.version,
        reason: b.reason,
        approvedByName: approvedBy,
        approvedBy: approver,
        order: state,
        notCollected: { onlineOrderId: c.id, reason: b.reason },
      });
      await w.db
        .update(liveOnlineOrders)
        .set({ status: 'not_collected', updatedAt: new Date() })
        .where(eq(liveOnlineOrders.id, c.id));
      const answer = c.data as RelayOnlineAccepted;
      return {
        onlineOrder: {
          ...answer.onlineOrder,
          status: 'not_collected',
          orderId: state.id,
          number: state.orderNumber,
          closedAt: now,
          closedByName: who,
          closedApprovedByName: approvedBy,
          closedReason: b.reason,
        },
        // The cloud logs the food as waste when this change reaches it.
        waste: null,
      };
    });
  });

  return {
    /**
     * Finish claims left halfway (the cloud's answer was lost, or the Relay restarted before making the order): the
     * same claim again, then the order once. Refused (expired, decided elsewhere): forgotten, nothing was made.
     */
    async recover(): Promise<number> {
      if (!link()) return 0;
      const open = await store.read((db) =>
        db.select().from(liveOnlineOrders).where(eq(liveOnlineOrders.status, 'claiming')),
      );
      let made = 0;
      for (const c of open) {
        let answer: RelayOnlineAccepted;
        try {
          answer = await claim(c);
        } catch (err) {
          if (refused(err)) await drop(c);
          continue;
        }
        await finish(c, answer);
        made += 1;
      }
      return made;
    },

    /**
     * Guest data is kept for `GUEST_DATA_RETENTION_DAYS` (as in the cloud, `online/retention.ts`): after that the order's
     * note (guest's name, phone and note) and its lines' notes are cleared and the claim row is forgotten. Money,
     * lines and events are untouched; nothing is emitted (the cloud clears its own copy).
     */
    async forgetGuests(now = new Date()): Promise<number> {
      const before = new Date(now.getTime() - GUEST_DATA_RETENTION_DAYS * 86_400_000);
      return store.read(async (db) => {
        const old = await db
          .select({ id: liveOnlineOrders.id, orderId: liveOnlineOrders.orderId })
          .from(liveOnlineOrders)
          .where(lt(liveOnlineOrders.createdAt, before));
        for (const row of old) {
          const [live] = await db.select().from(liveOrders).where(eq(liveOrders.id, row.orderId));
          if (live) {
            const state = live.data as OrderState;
            const data: OrderState = {
              ...state,
              note: ANONYMOUS_GUEST_NOTE,
              lines: state.lines.map((l) => ({ ...l, note: null })),
            };
            await db.update(liveOrders).set({ data }).where(eq(liveOrders.id, row.orderId));
          }
          await db.delete(liveOnlineOrders).where(eq(liveOnlineOrders.id, row.id));
        }
        // Deliveries: the same days, the same rule. A receipt that never came out holds the address too.
        const deliveries = await db
          .select()
          .from(liveOrders)
          .where(
            and(
              lt(liveOrders.openedAt, before),
              sql`json_type(${liveOrders.data}, '$.delivery') = 'object'`,
            ),
          );
        for (const row of deliveries)
          await db
            .update(liveOrders)
            .set({ data: withoutGuest(row.data as OrderState) })
            .where(eq(liveOrders.id, row.id));
        await db.delete(printJobs).where(lt(printJobs.createdAt, before));
        const kept = await forgetHeldGuests(
          db,
          before,
          old.map((r) => r.orderId),
        );
        return old.length + deliveries.length + kept;
      });
    },
  };
}

/** The guest and pickup time of the online orders among `orderIds` (kitchen display). */
export async function onlineOf(
  db: RelayDb,
  orderIds: string[],
): Promise<Map<string, { guestName: string; pickupAt: string }>> {
  if (orderIds.length === 0) return new Map();
  const rows = await db
    .select({
      orderId: liveOnlineOrders.orderId,
      guestName: liveOnlineOrders.guestName,
      pickupAt: liveOnlineOrders.pickupAt,
    })
    .from(liveOnlineOrders)
    .where(inArray(liveOnlineOrders.orderId, orderIds));
  return new Map(
    rows
      .filter((r) => r.guestName && r.pickupAt)
      .map((r) => [
        r.orderId,
        { guestName: guestFirstName(r.guestName!), pickupAt: r.pickupAt!.toISOString() },
      ]),
  );
}
