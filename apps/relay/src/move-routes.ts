import { schema } from '@tably/db/sqlite';
import {
  handOverSchema,
  mergeOrderSchema,
  moveItemsSchema,
  moveOrderSchema,
  newId,
  tradingDay,
  unlockOrderSchema,
  type Order,
  type OrderMove,
  type Unlocked,
} from '@tably/domain';
import {
  checkChange,
  checkJoinable,
  checkTakesItems,
  inBillOrder,
  moveContent,
  movedItems,
  moveExists,
  planJoin,
  planMoveItems,
  UNLOCK_MINUTES,
  waiterOf,
  type EventActor,
  type EventApprover,
  type KitchenTicketState,
  type MoveState,
  type OrderMoveEventType,
  type OrderState,
} from '@tably/pos-core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import { moneyOf, orderOf } from './money';
import { parse } from './parse';
import { saveState, stateToChange } from './pos-routes';
import type { Store, Writer } from './store';
import { settleTickets } from './kitchen-states';
import { ticketState } from './tickets';
import { guardWaiter, saveMove } from './waiter';

/*
 * Tables and waiters on the Relay (docs/phase-10-plan.md, part 2): the cloud's paths, rules and answers. Each action is one
 * write with one event that carries both bills, their tickets and the record of who did it, so the cloud does all or none.
 */

const { liveOnlineOrders, liveOrderMoves, liveOrders, liveTickets, orderCounters } = schema;
const idParam = z.object({ id: z.uuid() });
const conflict = (code: string, message: string) => new RelayError(409, code, message);
/** The bill with its lines as it shows them: what a plan starts from, as in the cloud. */
const inOrder = (s: OrderState): OrderState => ({ ...s, lines: inBillOrder(s.lines) });
const notFound = (message: string) => new RelayError(404, 'NOT_FOUND', message);

export function registerMoveRoutes(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  const nameOf = (mid: string) =>
    auth.venue().snapshot.staff.find((m) => m.membershipId === mid)?.displayName ?? 'Staff';
  const tableOf = (id: string | null) => auth.venue().snapshot.tables.find((t) => t.id === id);
  const tableName = (id: string | null) => tableOf(id)?.name ?? null;
  const show = async (db: RelayDb, state: OrderState): Promise<Order> =>
    orderOf(
      state,
      tableName,
      (await moneyOf(db, [state.id])).get(state.id),
      auth.hq.customers.nameOf,
    );

  async function billOf(db: RelayDb, id: string): Promise<OrderState> {
    const state = await stateToChange(db, id);
    if (!state || state.locationId !== auth.venue().identity.locationId)
      throw notFound('Order not found');
    return state;
  }

  async function moveState(db: RelayDb, s: OrderState): Promise<MoveState> {
    const [online] = await db
      .select({ id: liveOnlineOrders.id })
      .from(liveOnlineOrders)
      .where(eq(liveOnlineOrders.orderId, s.id));
    return {
      id: s.id,
      status: s.status,
      orderNumber: s.orderNumber,
      hasPayments: ((await moneyOf(db, [s.id])).get(s.id) ?? []).length > 0,
      online: online !== undefined,
      splitAt: s.splitAt,
      mergedInto: s.mergedInto,
    };
  }

  async function doneBefore(
    db: RelayDb,
    id: string | undefined,
    content: string,
  ): Promise<OrderMove | null> {
    if (!id) return null;
    const [row] = await db.select().from(liveOrderMoves).where(eq(liveOrderMoves.id, id));
    const move = row?.data as OrderMove | undefined;
    if (move && move.content !== content) throw moveExists();
    return move ?? null;
  }

  async function freeTable(db: RelayDb, tableId: string) {
    const table = tableOf(tableId);
    if (!table?.isActive) throw notFound('Table not found');
    const [there] = await db
      .select({ id: liveOrders.id })
      .from(liveOrders)
      .where(and(eq(liveOrders.tableId, tableId), eq(liveOrders.status, 'open')));
    if (there)
      throw new RelayError(409, 'TABLE_OCCUPIED', 'That table already has an open order', {
        orderId: there.id,
      });
    return table;
  }

  /** Keep the record and tell the cloud. */
  async function finish(
    w: Writer,
    claims: StaffClaims,
    type: OrderMoveEventType,
    order: OrderState,
    move: Partial<OrderMove> & Pick<OrderMove, 'kind' | 'content'>,
    more: {
      other?: OrderState;
      tickets?: KitchenTicketState[];
      approvedBy?: EventApprover | null;
    } = {},
  ) {
    const now = new Date();
    const by: EventActor = {
      membershipId: claims.mid,
      name: nameOf(claims.mid),
      deviceId: claims.did,
      hqAt: claims.hq ?? null,
    };
    const record: OrderMove = {
      id: newId(),
      orderId: order.id,
      orderNumber: order.orderNumber,
      toOrderId: null,
      toOrderNumber: null,
      fromTableId: null,
      fromTableName: null,
      toTableId: null,
      toTableName: null,
      fromMembershipId: null,
      fromName: null,
      toMembershipId: null,
      toName: null,
      items: [],
      approvedByName: null,
      byMembershipId: claims.mid,
      byName: nameOf(claims.mid),
      happenedAt: now.toISOString(),
      ...move,
    };
    await saveMove(w.db, record);
    w.emit({
      type,
      occurredAt: now.toISOString(),
      by,
      orderId: order.id,
      version: order.version,
      order,
      move: record,
      ...more,
    });
    return now;
  }

  app.post('/api/v1/orders/:id/move', async (req): Promise<Order> => {
    const claims = await auth.pos(req);
    const { id: orderId } = parse(idParam, req.params);
    const { id, tableId, version } = parse(moveOrderSchema, req.body);
    const venue = auth.venue();
    return store.write(venue.identity, async (w) => {
      const state = await billOf(w.db, orderId);
      const content = moveContent('table', state.id, { tableId });
      if (await doneBefore(w.db, id, content)) return show(w.db, state);
      if (state.status === 'open') await guardWaiter(w.db, venue, claims, state, new Date());
      checkChange(state, version);
      if (!state.tableId) throw conflict('NOT_AT_A_TABLE', 'That order is not at a table');
      const table = await freeTable(w.db, tableId);
      const from = state.tableId;
      state.tableId = table.id;
      // The guests sit there now, so the sale counts for that area.
      state.tableArea = table.area;
      state.version += 1;
      await saveState(w.db, state);
      await finish(w, claims, 'order.moved', state, {
        ...(id ? { id } : {}),
        kind: 'table',
        content,
        fromTableId: from,
        fromTableName: tableName(from),
        toTableId: table.id,
        toTableName: table.name,
      });
      return show(w.db, state);
    });
  });

  app.post('/api/v1/orders/:id/merge', async (req): Promise<Order> => {
    const claims = await auth.pos(req);
    const { id: orderId } = parse(idParam, req.params);
    const { id, toOrderId, version, toVersion } = parse(mergeOrderSchema, req.body);
    const venue = auth.venue();
    return store.write(venue.identity, async (w) => {
      const from = await billOf(w.db, orderId);
      const into = await billOf(w.db, toOrderId);
      const content = moveContent('merge', from.id, { toOrderId });
      if (await doneBefore(w.db, id, content)) return show(w.db, into);
      const now = new Date();
      for (const bill of [from, into])
        if (bill.status === 'open') await guardWaiter(w.db, venue, claims, bill, now);
      checkJoinable(await moveState(w.db, from), await moveState(w.db, into));
      checkChange(from, version);
      checkChange(into, toVersion);

      const plan = planJoin(inOrder(from), inOrder(into));
      const tickets = await w.db
        .update(liveTickets)
        .set({ orderId: into.id })
        .where(eq(liveTickets.orderId, from.id))
        .returning();
      into.lines = [...plan.into, ...plan.lines];
      Object.assign(into, {
        covers: plan.covers,
        note: plan.note,
        customerId: plan.customerId,
        billRequestedAt: null,
        version: into.version + 1,
      });
      Object.assign(from, {
        lines: [],
        status: 'void',
        closedAt: now.toISOString(),
        mergedInto: { orderId: into.id, orderNumber: into.orderNumber },
        billRequestedAt: null,
        version: from.version + 1,
      });
      await saveState(w.db, from);
      await saveState(w.db, into);
      await finish(
        w,
        claims,
        'order.merged',
        from,
        {
          id,
          kind: 'merge',
          content,
          toOrderId: into.id,
          toOrderNumber: into.orderNumber,
          fromTableId: from.tableId,
          fromTableName: tableName(from.tableId),
          toTableId: into.tableId,
          toTableName: tableName(into.tableId),
          items: movedItems(plan.lines),
        },
        { other: into, tickets: tickets.map(ticketState) },
      );
      return show(w.db, into);
    });
  });

  app.post('/api/v1/orders/:id/move-items', async (req): Promise<{ from: Order; to: Order }> => {
    const claims = await auth.pos(req);
    const { id: orderId } = parse(idParam, req.params);
    const b = parse(moveItemsSchema, req.body);
    const venue = auth.venue();
    return store.write(venue.identity, async (w) => {
      const from = await billOf(w.db, orderId);
      const onto = b.toOrderId ? await billOf(w.db, b.toOrderId) : undefined;
      const content = moveContent('items', from.id, {
        lines: b.lines.map((l) => [l.lineId, l.quantity]).sort(),
        to: b.toOrderId ?? [b.tableId, b.covers],
      });
      const done = await doneBefore(w.db, b.id, content);
      if (done)
        return {
          from: await show(w.db, from),
          to: await show(w.db, await billOf(w.db, done.toOrderId!)),
        };
      const now = new Date();
      for (const bill of onto ? [from, onto] : [from])
        if (bill.status === 'open') await guardWaiter(w.db, venue, claims, bill, now);
      if (onto) checkJoinable(await moveState(w.db, from), await moveState(w.db, onto));
      else checkTakesItems(await moveState(w.db, from));
      checkChange(from, b.version);
      if (onto) checkChange(onto, b.toVersion);

      const plan = planMoveItems(inOrder(from), b.lines, { newId, onto: onto && inOrder(onto) });
      const table = onto ? null : await freeTable(w.db, b.tableId!);
      let to = onto;
      if (table) {
        const { location, business } = venue.snapshot;
        const day = tradingDay(now, location.timezone, location.dayRolloverHour);
        const [counter] = await w.db
          .insert(orderCounters)
          .values({ locationId: location.id, tradingDay: day, lastNumber: 1 })
          .onConflictDoUpdate({
            target: [orderCounters.locationId, orderCounters.tradingDay],
            set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
          })
          .returning({ n: orderCounters.lastNumber });
        // Whose guests they are does not change; who opened it is whoever did this.
        const waiter = waiterOf(from);
        to = {
          id: newId(),
          orgId: from.orgId,
          businessId: from.businessId,
          locationId: from.locationId,
          orderNumber: counter!.n,
          tradingDay: day,
          type: 'dine_in',
          status: 'open',
          tableId: table.id,
          tableArea: table.area,
          covers: b.covers,
          note: null,
          version: 1,
          currency: business.currency,
          openedAt: now.toISOString(),
          openedByName: nameOf(claims.mid),
          openedByMembershipId: claims.mid,
          serverMembershipId: waiter.membershipId,
          serverName: waiter.membershipId ? waiter.name : null,
          closedAt: null,
          lines: [],
        };
        await w.db.insert(liveOrders).values({
          id: to.id,
          locationId: to.locationId,
          status: to.status,
          tableId: to.tableId,
          tradingDay: day,
          orderNumber: to.orderNumber,
          version: to.version,
          data: to,
          openedAt: now,
          updatedAt: now,
        });
      }
      const target = to!;

      const ids = plan.tickets.map((t) => t.id);
      const whole = ids.length
        ? await w.db.select().from(liveTickets).where(inArray(liveTickets.id, ids))
        : [];
      const tickets: KitchenTicketState[] = [];
      for (const t of plan.tickets) {
        const row = whole.find((x) => x.id === t.id)!;
        const next = t.cutId
          ? { ...row, id: t.cutId, orderId: target.id, splitFromId: row.id }
          : { ...row, orderId: target.id };
        if (t.cutId) await w.db.insert(liveTickets).values(next);
        else
          await w.db
            .update(liveTickets)
            .set({ orderId: target.id })
            .where(eq(liveTickets.id, row.id));
        tickets.push(ticketState(next));
      }

      target.lines = [...plan.onto, ...plan.goes];
      // Each part of a ticket by its own items: one with only ready ones is done, one with items left is not.
      const settled = [
        ...(await settleTickets(
          w.db,
          target,
          plan.tickets.map((t) => t.cutId ?? t.id),
        )),
        ...(await settleTickets(
          w.db,
          { lines: plan.stay },
          plan.tickets.map((t) => (t.cutId ? t.id : null)),
        )),
      ];
      const kept = tickets.filter((t) => !settled.some((s) => s.id === t.id));
      if (onto) {
        target.billRequestedAt = null;
        target.version += 1;
      }
      Object.assign(from, {
        lines: plan.stay,
        discount: plan.discount,
        covers: table ? Math.max(1, from.covers - b.covers) : from.covers,
        billRequestedAt: null,
        version: from.version + 1,
      });
      await saveState(w.db, from);
      await saveState(w.db, target);
      await finish(
        w,
        claims,
        'order.items_moved',
        from,
        {
          id: b.id,
          kind: 'items',
          content,
          toOrderId: target.id,
          toOrderNumber: target.orderNumber,
          fromTableId: from.tableId,
          fromTableName: tableName(from.tableId),
          toTableId: target.tableId,
          toTableName: tableName(target.tableId),
          items: movedItems(plan.goes),
        },
        { other: target, tickets: [...kept, ...settled] },
      );
      return { from: await show(w.db, from), to: await show(w.db, target) };
    });
  });

  app.post('/api/v1/orders/:id/hand-over', async (req): Promise<Order> => {
    const claims = await auth.pos(req);
    const { id: orderId } = parse(idParam, req.params);
    const { id, version, membershipId } = parse(handOverSchema, req.body);
    const venue = auth.venue();
    return store.write(venue.identity, async (w) => {
      const state = await billOf(w.db, orderId);
      const content = moveContent('hand_over', state.id, { membershipId });
      if (await doneBefore(w.db, id, content)) return show(w.db, state);
      if (state.status === 'open') await guardWaiter(w.db, venue, claims, state, new Date());
      checkChange(state, version);
      // HQ's copy has everybody who may sign in here.
      const to = venue.snapshot.staff.find((m) => m.membershipId === membershipId);
      if (!to) throw notFound('That person was not found');
      const waiter = waiterOf(state);
      if (waiter.membershipId === membershipId)
        throw conflict('SAME_WAITER', `This is ${to.displayName}’s bill already`);
      if (!to.permissions.includes('pos:use'))
        throw conflict('NOT_WORKING_HERE', `${to.displayName} does not take orders here`);
      state.serverMembershipId = membershipId;
      state.serverName = to.displayName;
      state.version += 1;
      await saveState(w.db, state);
      await finish(w, claims, 'order.handed_over', state, {
        id,
        kind: 'hand_over',
        content,
        fromMembershipId: waiter.membershipId,
        fromName: waiter.name,
        toMembershipId: membershipId,
        toName: to.displayName,
      });
      return show(w.db, state);
    });
  });

  app.post('/api/v1/orders/:id/unlock', async (req): Promise<Unlocked> => {
    const claims = await auth.pos(req);
    const { id: orderId } = parse(idParam, req.params);
    const { approval } = parse(unlockOrderSchema, req.body);
    // Not a PIN counted for a bill that is closed or not here.
    await store.read(async (db) => checkChange(await billOf(db, orderId)));
    const approver = await auth.authorise(claims, 'orders:change_others', approval, true);
    return store.write(auth.venue().identity, async (w) => {
      const state = await billOf(w.db, orderId);
      checkChange(state);
      const at = await finish(
        w,
        claims,
        'order.unlocked',
        state,
        {
          kind: 'unlock',
          content: moveContent('unlock', state.id, {}),
          approvedByName: approver!.name,
        },
        { approvedBy: approver },
      );
      return { until: new Date(at.getTime() + UNLOCK_MINUTES * 60_000).toISOString() };
    });
  });
}
