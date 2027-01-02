import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  handOverSchema,
  mergeOrderSchema,
  moveItemsSchema,
  moveOrderSchema,
  newId,
  orderSchema,
  tradingDay,
  unlockedSchema,
  unlockOrderSchema,
  uuidSchema,
} from '@tably/domain';
import {
  checkChange,
  checkJoinable,
  checkTakesItems,
  moveContent,
  movedItems,
  moveExists,
  planJoin,
  planMoveItems,
  UNLOCK_MINUTES,
  waiterOf,
} from '@tably/pos-core';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { makeApprover } from '../approval';
import type { AuthService } from '../auth/service';
import { canAccessLocation, conflict, violatedConstraint } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { settleTickets } from '../kitchen/states';
import { takeOrderNumber } from '../online/online-orders';
import {
  doneBefore,
  guardWaiter,
  memberName,
  moveStates,
  recordMove,
  type OrderRow,
} from '../orders/moves';
import { assertNotRelayOwned } from '../relay/owned';
import { loadOrders } from './orders';

/*
 * Tables and waiters in the cloud (docs/phase-10-plan.md, part 2). At a Relay location the Relay does all of this. Nothing
 * here sends food, moves stock or posts: items keep their kitchen tickets, and a bill is a sale only once it is paid.
 */

const {
  businesses,
  diningTables,
  kitchenTickets,
  locations,
  memberships,
  orderLines,
  orders,
  roles,
  users,
} = schema;
type TableRow = typeof diningTables.$inferSelect;
type LineRow = typeof orderLines.$inferSelect;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const params = z.object({ id: uuidSchema });

const occupied = (orderId?: string) =>
  new AppError(
    409,
    'TABLE_OCCUPIED',
    'That table already has an open order',
    orderId ? { orderId } : undefined,
  );

/** Two tablets at the same moment: the table was taken, or the same id was used for another action. */
async function atOnce<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    const constraint = violatedConstraint(err);
    if (constraint === 'order_moves_pkey') throw moveExists();
    if (constraint) throw occupied();
    throw err;
  }
}

export const orderMoveRoutes: FastifyPluginAsyncZod<{ db: Db; auth: AuthService }> = async (
  app,
  { db, auth },
) => {
  const approverOf = makeApprover(auth);
  const usePos = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use'))
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
  };

  /** The bills, locked in the order of their ids; the first asked for is the first answered. */
  async function lockBills(tx: Tx, req: FastifyRequest, ids: string[]): Promise<OrderRow[]> {
    const rows = await tx
      .select()
      .from(orders)
      .where(inArray(orders.id, ids))
      .orderBy(asc(orders.id))
      .for('update');
    const found = ids.map((id) => rows.find((r) => r.id === id));
    for (const row of found) {
      if (!row) throw notFound('Order not found');
      if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
        throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
      if (row.locationId !== found[0]!.locationId) throw notFound('Order not found');
    }
    return found as OrderRow[];
  }

  /** Before the bills, so that two moves never wait for each other; against its removal in HQ too. */
  const lockTable = async (tx: Tx, id: string): Promise<TableRow | undefined> =>
    (await tx.select().from(diningTables).where(eq(diningTables.id, id)).for('share'))[0];

  async function assertFree(
    tx: Tx,
    table: TableRow | undefined,
    locationId: string,
  ): Promise<TableRow> {
    if (!table?.isActive || table.locationId !== locationId) throw notFound('Table not found');
    const [there] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tableId, table.id), eq(orders.status, 'open')));
    if (there) throw occupied(there.id);
    return table;
  }

  const tableNameOf = async (tx: Tx, id: string | null): Promise<string | null> =>
    id === null
      ? null
      : ((
          await tx
            .select({ name: diningTables.name })
            .from(diningTables)
            .where(eq(diningTables.id, id))
        )[0]?.name ?? null);

  const whoOf = async (tx: Tx, req: FastifyRequest) => ({
    membershipId: req.user.mid,
    name: await memberName(tx, req.user.mid),
    deviceId: req.user.did ?? null,
  });

  /** The bills as they are now, in this order. */
  async function show(tx: Tx, ids: string[]) {
    const all = await loadOrders(tx, await tx.select().from(orders).where(inArray(orders.id, ids)));
    return ids.map((id) => all.find((o) => o.id === id)!);
  }

  /** In the order the bill shows them (`loadOrders`): odd cents of a discount go by place. */
  const linesOf = (tx: Tx, orderId: string): Promise<LineRow[]> =>
    tx
      .select()
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId))
      .orderBy(asc(orderLines.course), asc(orderLines.createdAt), asc(orderLines.id));

  /** A line that was there and now has its last cent written down (`settleCent`); mostly none. */
  async function saveSettled<L extends { id: string; carried?: LineRow['carried'] | undefined }>(
    tx: Tx,
    were: readonly L[],
    are: readonly L[],
  ) {
    for (const l of are)
      if (!were.includes(l))
        await tx
          .update(orderLines)
          .set({ discount: null, carried: l.carried ?? null })
          .where(eq(orderLines.id, l.id));
  }

  /** pos-core reads times as text; the database has them as dates. */
  const forRules = (rows: LineRow[]) =>
    rows.map((l) => ({
      ...l,
      status: l.status as 'pending' | 'sent' | 'void',
      sentAt: l.sentAt?.toISOString() ?? null,
    }));

  app.post(
    '/orders/:id/move',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Move an open order to a free table at the same location',
        security: bearer,
        params,
        body: moveOrderSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      atOnce(
        withTenant(db, req.user.org, async (tx) => {
          const { id, tableId, version } = req.body;
          const to = await lockTable(tx, tableId);
          const [order] = (await lockBills(tx, req, [req.params.id])) as [OrderRow];
          const content = moveContent('table', order.id, { tableId });
          if (await doneBefore(tx, id, content)) return (await show(tx, [order.id]))[0]!;
          await assertNotRelayOwned(tx, order.locationId);
          if (order.status === 'open') await guardWaiter(tx, req.user, order);
          checkChange(order, version);
          if (!order.tableId) throw conflict('That order is not at a table', 'NOT_AT_A_TABLE');
          const table = await assertFree(tx, to, order.locationId);
          // The guests sit there now, so the sale counts for that area.
          await tx
            .update(orders)
            .set({ tableId: table.id, tableArea: table.area, version: order.version + 1 })
            .where(eq(orders.id, order.id));
          await recordMove(tx, order, await whoOf(tx, req), {
            ...(id ? { id } : {}),
            kind: 'table',
            content,
            fromTableId: order.tableId,
            fromTableName: await tableNameOf(tx, order.tableId),
            toTableId: table.id,
            toTableName: table.name,
          });
          return (await show(tx, [order.id]))[0]!;
        }),
      ),
  );

  app.post(
    '/orders/:id/merge',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Join this open bill into another, which keeps its number, table and waiter',
        security: bearer,
        params,
        body: mergeOrderSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      atOnce(
        withTenant(db, req.user.org, async (tx) => {
          const { id, toOrderId, version, toVersion } = req.body;
          const [from, into] = (await lockBills(tx, req, [req.params.id, toOrderId])) as [
            OrderRow,
            OrderRow,
          ];
          const content = moveContent('merge', from.id, { toOrderId });
          if (await doneBefore(tx, id, content)) return (await show(tx, [into.id]))[0]!;
          await assertNotRelayOwned(tx, from.locationId);
          for (const bill of [from, into])
            if (bill.status === 'open') await guardWaiter(tx, req.user, bill);
          const [a, b] = await moveStates(tx, [from, into]);
          checkJoinable(a!, b!);
          checkChange(from, version);
          checkChange(into, toVersion);

          const there = forRules(await linesOf(tx, into.id));
          const plan = planJoin(
            { ...from, lines: forRules(await linesOf(tx, from.id)) },
            { ...into, lines: there },
          );
          await saveSettled(tx, there, plan.into);
          for (const l of plan.lines)
            await tx
              .update(orderLines)
              .set({
                orderId: into.id,
                seat: l.seat,
                discount: l.discount ?? null,
                carried: l.carried ?? null,
              })
              .where(eq(orderLines.id, l.id));
          await tx
            .update(kitchenTickets)
            .set({ orderId: into.id })
            .where(eq(kitchenTickets.orderId, from.id));
          await tx
            .update(orders)
            .set({
              status: 'void',
              closedAt: new Date(),
              mergedInto: { orderId: into.id, orderNumber: into.orderNumber },
              billRequestedAt: null,
              version: from.version + 1,
            })
            .where(eq(orders.id, from.id));
          await tx
            .update(orders)
            .set({
              covers: plan.covers,
              note: plan.note,
              customerId: plan.customerId,
              billRequestedAt: null,
              version: into.version + 1,
            })
            .where(eq(orders.id, into.id));
          await recordMove(tx, from, await whoOf(tx, req), {
            id,
            kind: 'merge',
            content,
            toOrderId: into.id,
            toOrderNumber: into.orderNumber,
            fromTableId: from.tableId,
            fromTableName: await tableNameOf(tx, from.tableId),
            toTableId: into.tableId,
            toTableName: await tableNameOf(tx, into.tableId),
            items: movedItems(plan.lines),
          });
          return (await show(tx, [into.id]))[0]!;
        }),
      ),
  );

  app.post(
    '/orders/:id/move-items',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Move items, or part of a quantity, to another open bill or to a free table',
        security: bearer,
        params,
        body: moveItemsSchema,
        response: { 200: z.object({ from: orderSchema, to: orderSchema }), ...errors },
      },
    },
    async (req) =>
      atOnce(
        withTenant(db, req.user.org, async (tx) => {
          const { id, version, lines, toOrderId, toVersion, tableId, covers } = req.body;
          const wanted = tableId ? await lockTable(tx, tableId) : undefined;
          const [from, onto] = (await lockBills(tx, req, [
            req.params.id,
            ...(toOrderId ? [toOrderId] : []),
          ])) as [OrderRow, OrderRow | undefined];
          const content = moveContent('items', from.id, {
            lines: lines.map((l) => [l.lineId, l.quantity]).sort(),
            to: toOrderId ?? [tableId, covers],
          });
          const both = async (to: string) => {
            const [a, b] = await show(tx, [from.id, to]);
            return { from: a!, to: b! };
          };
          const done = await doneBefore(tx, id, content);
          if (done) return both(done.toOrderId!);
          await assertNotRelayOwned(tx, from.locationId);
          for (const bill of onto ? [from, onto] : [from])
            if (bill.status === 'open') await guardWaiter(tx, req.user, bill);
          const states = await moveStates(tx, onto ? [from, onto] : [from]);
          if (onto) checkJoinable(states[0]!, states[1]!);
          else checkTakesItems(states[0]!);
          checkChange(from, version);
          if (onto) checkChange(onto, toVersion);

          const rows = await linesOf(tx, from.id);
          const there = onto ? forRules(await linesOf(tx, onto.id)) : [];
          const plan = planMoveItems({ ...from, lines: forRules(rows) }, lines, {
            newId,
            onto: onto && { ...onto, lines: there },
          });
          const table = onto ? null : await assertFree(tx, wanted, from.locationId);
          const who = await whoOf(tx, req);
          let to = onto;
          if (table) {
            const [loc] = await tx
              .select({
                timezone: locations.timezone,
                dayRolloverHour: locations.dayRolloverHour,
                currency: businesses.currency,
              })
              .from(locations)
              .innerJoin(businesses, eq(businesses.id, locations.businessId))
              .where(eq(locations.id, from.locationId));
            const day = tradingDay(new Date(), loc!.timezone, loc!.dayRolloverHour);
            // Whose guests they are does not change; who opened it is whoever did this.
            const waiter = waiterOf(from);
            [to] = await tx
              .insert(orders)
              .values({
                orgId: from.orgId,
                businessId: from.businessId,
                locationId: from.locationId,
                orderNumber: await takeOrderNumber(tx, from, day),
                tradingDay: day,
                type: 'dine_in',
                tableId: table.id,
                tableArea: table.area,
                covers,
                currency: loc!.currency,
                openedByMembershipId: who.membershipId,
                openedByName: who.name,
                serverMembershipId: waiter.membershipId,
                serverName: waiter.membershipId ? waiter.name : null,
              })
              .returning();
          }
          const target = to!;

          // Tickets first: a line names its ticket.
          for (const t of plan.tickets) {
            if (t.cutId === null) {
              await tx
                .update(kitchenTickets)
                .set({ orderId: target.id })
                .where(eq(kitchenTickets.id, t.id));
              continue;
            }
            const [whole] = await tx
              .select()
              .from(kitchenTickets)
              .where(eq(kitchenTickets.id, t.id))
              // A kitchen screen may be bumping it.
              .for('update');
            await tx
              .insert(kitchenTickets)
              .values({ ...whole!, id: t.cutId, orderId: target.id, splitFromId: t.id });
          }
          await saveSettled(tx, there, plan.onto);
          const cutFrom = new Map(plan.cut.map((c) => [c.to, c.from]));
          for (const l of plan.goes) {
            const set = {
              orderId: target.id,
              seat: l.seat,
              ticketId: l.ticketId,
              quantity: l.quantity,
              comps: l.comps,
              discount: l.discount ?? null,
              carried: l.carried ?? null,
            };
            const source = cutFrom.get(l.id);
            if (source) {
              const row = rows.find((r) => r.id === source)!;
              await tx.insert(orderLines).values({ ...row, ...set, id: l.id });
            } else await tx.update(orderLines).set(set).where(eq(orderLines.id, l.id));
          }
          // Each part of a ticket by its own items: one with only ready ones is done, one with items left is not.
          await settleTickets(
            tx,
            plan.tickets.flatMap((t) => [t.id, t.cutId]),
          );
          for (const l of plan.stay)
            if (l.status !== 'void')
              await tx
                .update(orderLines)
                .set({
                  quantity: l.quantity,
                  comps: l.comps,
                  discount: l.discount ?? null,
                  carried: l.carried ?? null,
                })
                .where(eq(orderLines.id, l.id));

          await tx
            .update(orders)
            .set({
              discount: plan.discount,
              covers: table ? Math.max(1, from.covers - covers) : from.covers,
              billRequestedAt: null,
              version: from.version + 1,
            })
            .where(eq(orders.id, from.id));
          if (onto)
            await tx
              .update(orders)
              .set({ billRequestedAt: null, version: onto.version + 1 })
              .where(eq(orders.id, onto.id));
          await recordMove(tx, from, who, {
            id,
            kind: 'items',
            content,
            toOrderId: target.id,
            toOrderNumber: target.orderNumber,
            fromTableId: from.tableId,
            fromTableName: await tableNameOf(tx, from.tableId),
            toTableId: target.tableId,
            toTableName: table?.name ?? (await tableNameOf(tx, target.tableId)),
            items: movedItems(plan.goes),
          });
          return both(target.id);
        }),
      ),
  );

  app.post(
    '/orders/:id/hand-over',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Give an open bill to another waiter; who opened it stays on record',
        security: bearer,
        params,
        body: handOverSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      atOnce(
        withTenant(db, req.user.org, async (tx) => {
          const { id, version, membershipId } = req.body;
          const [order] = (await lockBills(tx, req, [req.params.id])) as [OrderRow];
          const content = moveContent('hand_over', order.id, { membershipId });
          if (await doneBefore(tx, id, content)) return (await show(tx, [order.id]))[0]!;
          await assertNotRelayOwned(tx, order.locationId);
          if (order.status === 'open') await guardWaiter(tx, req.user, order);
          checkChange(order, version);
          const [to] = await tx
            .select({
              name: users.displayName,
              isActive: memberships.isActive,
              userActive: users.isActive,
              businessId: memberships.businessId,
              locationId: memberships.locationId,
              permissions: roles.permissions,
            })
            .from(memberships)
            .innerJoin(users, eq(users.id, memberships.userId))
            .innerJoin(roles, eq(roles.id, memberships.roleId))
            .where(eq(memberships.id, membershipId));
          if (!to) throw notFound('That person was not found');
          const waiter = waiterOf(order);
          if (waiter.membershipId === membershipId)
            throw conflict(`This is ${to.name}’s bill already`, 'SAME_WAITER');
          if (
            !to.isActive ||
            !to.userActive ||
            !to.permissions.includes('pos:use') ||
            (to.businessId && to.businessId !== order.businessId) ||
            (to.locationId && to.locationId !== order.locationId)
          )
            throw conflict(`${to.name} does not take orders here`, 'NOT_WORKING_HERE');
          await tx
            .update(orders)
            .set({
              serverMembershipId: membershipId,
              serverName: to.name,
              version: order.version + 1,
            })
            .where(eq(orders.id, order.id));
          await recordMove(tx, order, await whoOf(tx, req), {
            id,
            kind: 'hand_over',
            content,
            fromMembershipId: waiter.membershipId,
            fromName: waiter.name,
            toMembershipId: membershipId,
            toName: to.name,
          });
          return (await show(tx, [order.id]))[0]!;
        }),
      ),
  );

  app.post(
    '/orders/:id/unlock',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: `A manager's PIN opens another waiter's bill for whoever asks, for ${UNLOCK_MINUTES} minutes`,
        security: bearer,
        params,
        body: unlockOrderSchema,
        response: { 200: unlockedSchema, ...errors },
      },
    },
    async (req) => {
      const readable = async (tx: Tx) => {
        const [order] = (await lockBills(tx, req, [req.params.id])) as [OrderRow];
        await assertNotRelayOwned(tx, order.locationId);
        checkChange(order, undefined);
        return order;
      };
      // Not a PIN counted for a bill that is closed or elsewhere.
      await withTenant(db, req.user.org, readable);
      const approver = await approverOf(req, 'orders:change_others', req.body.approval, true);
      return withTenant(db, req.user.org, async (tx) => {
        const order = await readable(tx);
        const now = new Date();
        await recordMove(tx, order, await whoOf(tx, req), {
          kind: 'unlock',
          content: moveContent('unlock', order.id, {}),
          approvedByName: approver!.name,
          happenedAt: now.toISOString(),
        });
        return { until: new Date(now.getTime() + UNLOCK_MINUTES * 60_000).toISOString() };
      });
    },
  );
};
