import { schema } from '@tably/db/sqlite';
import {
  isBillHeld,
  acceptTableRequestSchema,
  isOldDrawer,
  newId,
  rejectTableRequestSchema,
  tablePauseSchema,
  tradingDay,
  type Order,
  type RelayTableAccepted,
  type TableRequest,
  type TableRequestsList,
} from '@tably/domain';
import {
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
import { assertNewOrders, openDrawerOf } from './cash-control';
import { CloudError } from './cloud';
import type { RelayDb } from './db';
import { moneyOf, orderOf } from './money';
import { fromCloud, type OnlineLink } from './online-routes';
import { parse } from './parse';
import { assertHere, assertNotHeld, heldCount } from './holds';
import { loadState } from './pos-routes';
import { queueKitchenTickets, type PrintService } from './printing';
import type { Store, Writer } from './store';
import { kitchenTicketOf } from './tickets';

const { liveTableRequests, liveOrders, liveTickets, orderCounters } = schema;
type ClaimRow = typeof liveTableRequests.$inferSelect;

const idParam = z.object({ id: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });
const NEEDS = 'Orders from the table need';

/** The cloud decided against it for good: nothing was made, forget the claim. */
const refused = (err: unknown) =>
  err instanceof CloudError &&
  ['TABLE_REQUEST_EXPIRED', 'TABLE_REQUEST_DECIDED', 'TABLE_REMOVED', 'NOT_FOUND'].includes(
    err.code,
  );

/** An accepted request is kept this long, for the list and repeats. */
const KEEP_MS = 7 * 86_400_000;

/**
 * Orders from the table on a Relay location (docs/phase-8-plan.md §10), for the terminal: the cloud's paths and answers. The
 * cloud keeps the request and decides once; accepting claims it there, then puts its items on the table's bill here, in one
 * change with its events, so the Relay stays the location's one writer. `recover()` finishes what a lost answer or a restart
 * left halfway.
 */
export function registerTableRoutes(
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
  const tableOf = (id: string) => auth.venue().snapshot.tables.find((t) => t.id === id);
  const here = (locationId: string) => {
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
  };
  const cloud = () => {
    const l = link();
    if (!l) throw new RelayError(503, 'RELAY_NOT_PAIRED', 'This Relay is not paired with Tably');
    return l;
  };
  const answers = async (req: FastifyRequest): Promise<StaffClaims> => {
    const claims = await auth.pos(req);
    if (!claims.perms.includes('tables:answer'))
      throw new RelayError(403, 'MISSING_PERMISSION', 'Missing permission tables:answer');
    return claims;
  };
  const orderFor = async (db: RelayDb, state: OrderState): Promise<Order> =>
    orderOf(
      state,
      (id) => tableOf(id)?.name ?? null,
      (await moneyOf(db, [state.id])).get(state.id) ?? [],
      auth.hq.customers.nameOf,
    );

  /** What this Relay knows better than the cloud: the tables' open bills, and the bills accepted items went on. */
  async function overlay(db: RelayDb, list: TableRequestsList): Promise<TableRequestsList> {
    if (list.requests.length === 0) return list;
    const claims = new Map(
      (
        await db
          .select()
          .from(liveTableRequests)
          .where(
            inArray(
              liveTableRequests.id,
              list.requests.map((r) => r.id),
            ),
          )
      ).map((c) => [c.id, c]),
    );
    const requests: TableRequest[] = [];
    for (const r of list.requests) {
      if (r.status === 'pending') {
        const [open] = await openAt(db, r.tableId);
        const order = open ? await orderFor(db, open) : null;
        requests.push({
          ...r,
          bill: order ? { number: order.orderNumber, totalMinor: order.totalMinor } : null,
        });
        continue;
      }
      const orderId = claims.get(r.id)?.orderId;
      const state = orderId ? await loadState(db, orderId) : null;
      requests.push(state ? { ...r, orderId: state.id, orderNumber: state.orderNumber } : r);
    }
    return { ...list, requests };
  }

  const openAt = async (db: RelayDb, tableId: string) =>
    (
      await db
        .select()
        .from(liveOrders)
        .where(and(eq(liveOrders.status, 'open'), eq(liveOrders.tableId, tableId)))
    ).map((r) => r.data as OrderState);

  /** Ask the cloud for this claim (the same claim id every time). */
  const claim = (c: ClaimRow) =>
    cloud().call<RelayTableAccepted>('POST', `/relay/table-requests/${c.id}/accept`, {
      claimId: c.claimId,
      by: { membershipId: c.claimedByMembershipId, name: c.claimedByName },
    });
  const drop = (c: ClaimRow) =>
    store.write(
      auth.venue().identity,
      (w) => w.db.delete(liveTableRequests).where(eq(liveTableRequests.id, c.id)),
      { command: false },
    );

  /** Put a confirmed request's items on the table's bill, or on a new one, and send them. Done already: that bill. */
  async function make(w: Writer, c: ClaimRow, answer: RelayTableAccepted): Promise<OrderState> {
    const [mine] = await w.db
      .select()
      .from(liveTableRequests)
      .where(eq(liveTableRequests.id, c.id));
    if (mine?.orderId) {
      await assertHere(w.db, mine.orderId);
      return (await loadState(w.db, mine.orderId))!;
    }
    const { identity, snapshot } = auth.venue();
    const { location } = snapshot;
    const now = new Date();
    const at = now.toISOString();
    const by: EventActor = {
      membershipId: c.claimedByMembershipId,
      name: c.claimedByName,
      deviceId: c.claimedByDeviceId,
      hqAt: null,
    };
    const { tableId, tableName } = answer.request;
    let [state] = await openAt(w.db, tableId);
    if (state) await assertNotHeld(w.db, state.id);
    else {
      const day = tradingDay(now, location.timezone, location.dayRolloverHour);
      const [counter] = await w.db
        .insert(orderCounters)
        .values({ locationId: location.id, tradingDay: day, lastNumber: 1 })
        .onConflictDoUpdate({
          target: [orderCounters.locationId, orderCounters.tradingDay],
          set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
        })
        .returning({ n: orderCounters.lastNumber });
      state = {
        id: newId(),
        orgId: identity.orgId,
        businessId: identity.businessId,
        locationId: location.id,
        orderNumber: counter!.n,
        tradingDay: day,
        type: 'dine_in',
        status: 'open',
        tableId,
        tableArea: tableOf(tableId)?.area ?? null,
        covers: c.covers,
        note: null,
        version: 1,
        currency: snapshot.business.currency,
        openedAt: at,
        openedByName: c.claimedByName,
        openedByMembershipId: c.claimedByMembershipId,
        closedAt: null,
        lines: [],
      };
      await w.db.insert(liveOrders).values({
        id: state.id,
        locationId: state.locationId,
        status: state.status,
        tableId,
        tradingDay: day,
        orderNumber: state.orderNumber,
        version: 1,
        data: state,
        openedAt: now,
        updatedAt: now,
      });
      w.emit({
        type: 'order.opened',
        occurredAt: at,
        receivedAt: at,
        by,
        orderId: state.id,
        version: 1,
        order: structuredClone(state),
      });
    }
    // Only these are sent: what a waiter typed and has not sent stays as it is.
    const added: RelayLine[] = answer.lines.map((l) => ({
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
      alcohol: l.alcohol,
      revenueAccountId: l.revenueAccountId,
      createdAt: at,
      voidedAt: null,
    }));
    const tickets: KitchenTicketState[] = [];
    for (const { stationId, lineIds } of ticketsToSend(added)) {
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
      for (const line of added.filter((l) => lineIds.includes(l.id)))
        Object.assign(line, { status: 'sent', sentAt: at, ticketId: ticket.id });
      tickets.push(ticket);
    }
    state.lines.push(...added);
    // More was ordered, so the bill is no longer asked for.
    state.billRequestedAt = null;
    state.version += 1;
    await w.db
      .update(liveOrders)
      .set({ version: state.version, data: state, updatedAt: now })
      .where(eq(liveOrders.id, state.id));
    w.emit({
      type: 'order.sent',
      occurredAt: at,
      receivedAt: at,
      by,
      orderId: state.id,
      version: state.version,
      order: state,
      tickets,
      tableRequestId: c.id,
    });
    const sent = state;
    await queueKitchenTickets(
      w.db,
      tickets.map((t) =>
        kitchenTicketOf(t, sent, (id) => (id ? (tableOf(id)?.name ?? tableName) : null)),
      ),
      {
        stations: snapshot.menu.stations,
        courseNames: snapshot.menu.courseNames,
        timezone: location.timezone,
      },
    );
    await w.db
      .update(liveTableRequests)
      .set({ status: 'accepted', orderId: state.id, data: answer, updatedAt: now })
      .where(eq(liveTableRequests.id, c.id));
    return state;
  }

  /**
   * While the drawer of an earlier day is open no new bill starts, but items still go on one that is open. Which table a
   * request is of only the cloud knows, so it is asked, and only then. One claimed before goes on.
   */
  async function assertBillFor(id: string): Promise<void> {
    const { location } = auth.venue().snapshot;
    const stop = await store.read(async (db) => {
      const [claimed] = await db
        .select({ id: liveTableRequests.id })
        .from(liveTableRequests)
        .where(eq(liveTableRequests.id, id));
      return (
        !claimed &&
        (isOldDrawer(await openDrawerOf(db, location), new Date()) ||
          (await heldCount(db, location.id)).conflict > 0)
      );
    });
    if (!stop) return;
    let list: TableRequestsList;
    try {
      list = await cloud().call<TableRequestsList>('GET', '/relay/table-requests');
    } catch (err) {
      throw fromCloud(err, NEEDS);
    }
    const asked = list.requests.find((r) => r.id === id);
    await store.read(async (db) => {
      const [bill] = asked ? await openAt(db, asked.tableId) : [];
      if (bill) await assertNotHeld(db, bill.id);
      else await assertNewOrders(db, location, new Date());
    });
  }

  async function finish(c: ClaimRow, answer: RelayTableAccepted): Promise<Order> {
    const state = await store.write(auth.venue().identity, (w) => make(w, c, answer));
    printing?.kick();
    return store.read((db) => orderFor(db, state));
  }
  const withOrder = (r: TableRequest, order: Order): TableRequest => ({
    ...r,
    orderId: order.id,
    orderNumber: order.orderNumber,
  });

  app.get('/api/v1/locations/:locationId/table-requests', async (req) => {
    await answers(req);
    here(parse(locationParam, req.params).locationId);
    let list: TableRequestsList;
    try {
      list = await cloud().call<TableRequestsList>('GET', '/relay/table-requests');
    } catch (err) {
      throw fromCloud(err, NEEDS);
    }
    return store.read((db) => overlay(db, list));
  });

  app.post('/api/v1/table-requests/:id/accept', async (req) => {
    const claims = await answers(req);
    const { id } = parse(idParam, req.params);
    const { covers } = parse(acceptTableRequestSchema, req.body ?? {});
    await assertBillFor(id);
    // 1. This Relay's claim: found (a retry, a second tablet) or made now. 2. The cloud decides. 3. The items go on the bill.
    const row = await store.write(
      auth.venue().identity,
      async (w) => {
        const [found] = await w.db
          .select()
          .from(liveTableRequests)
          .where(eq(liveTableRequests.id, id));
        if (found) return found;
        const now = new Date();
        const [made] = await w.db
          .insert(liveTableRequests)
          .values({
            id,
            claimId: newId(),
            covers,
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
    if (row.orderId) {
      const order = await store.read(async (db) => {
        await assertHere(db, row.orderId!);
        return orderFor(db, (await loadState(db, row.orderId!))!);
      });
      return { request: withOrder((row.data as RelayTableAccepted).request, order), order };
    }
    let answer: RelayTableAccepted;
    try {
      answer = await claim(row);
    } catch (err) {
      if (refused(err)) await drop(row);
      throw fromCloud(err, NEEDS);
    }
    const order = await finish(row, answer);
    return { request: withOrder(answer.request, order), order };
  });

  app.post('/api/v1/table-requests/:id/reject', async (req) => {
    const claims = await answers(req);
    const { id } = parse(idParam, req.params);
    const { reason } = parse(rejectTableRequestSchema, req.body);
    try {
      return await cloud().call<TableRequest>('POST', `/relay/table-requests/${id}/reject`, {
        reason,
        by: { membershipId: claims.mid, name: nameOf(claims.mid) },
      });
    } catch (err) {
      throw fromCloud(err, NEEDS);
    }
  });

  app.post('/api/v1/locations/:locationId/table-pause', async (req) => {
    await answers(req);
    here(parse(locationParam, req.params).locationId);
    const b = parse(tablePauseSchema, req.body);
    let list: TableRequestsList;
    try {
      list = await cloud().call<TableRequestsList>('POST', '/relay/table-pause', b);
    } catch (err) {
      throw fromCloud(err, NEEDS);
    }
    return store.read((db) => overlay(db, list));
  });

  return {
    /** Finish claims left halfway, each once. Refused by the cloud: forgotten, nothing was made. */
    async recover(): Promise<number> {
      if (!link()) return 0;
      const open = await store.read((db) =>
        db.select().from(liveTableRequests).where(eq(liveTableRequests.status, 'claiming')),
      );
      let made = 0;
      for (const c of open) {
        let answer: RelayTableAccepted;
        try {
          answer = await claim(c);
        } catch (err) {
          if (refused(err)) await drop(c);
          continue;
        }
        try {
          await finish(c, answer);
        } catch (err) {
          // The table's bill is held: it goes on once a manager settled that.
          if (err instanceof RelayError && isBillHeld(err.code)) continue;
          throw err;
        }
        made += 1;
      }
      return made;
    },
    /** Old answered ones; their bills stay. */
    forget: (now = new Date()) =>
      store.read((db) =>
        db
          .delete(liveTableRequests)
          .where(
            and(
              eq(liveTableRequests.status, 'accepted'),
              lt(liveTableRequests.createdAt, new Date(now.getTime() - KEEP_MS)),
            ),
          ),
      ),
  };
}
