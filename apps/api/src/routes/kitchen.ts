import { schema } from '@tably/db/pg';
import {
  cantMakeSchema,
  errorResponseSchema,
  minuteLabel,
  kitchenBoardSchema,
  kitchenItemAvailabilitySchema,
  kitchenItemSchema,
  kitchenStepSchema,
  kitchenTicketSchema,
  tradingDay,
  uuidSchema,
  withdrawAskSchema,
  type KitchenTicket,
  type LineKitchen,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  askItem,
  bumpItems,
  localTime,
  recallItems,
  stationNumbers,
  stepItem,
  withdrawAsk,
  type CountedTicket,
  type KitchenLineRecord,
} from '@tably/pos-core';
import { assertNotRelayOwned } from '../relay/owned';
import { setAvailability } from '../availability';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { DEVICE_TOKEN_HEADER, type DeviceContext } from '../plugins/auth';
import { type GuestMail } from '../online/guest-mail';
import {
  changeItems,
  kitchenLine,
  linesOfTickets,
  lockTicket,
  saveKitchen,
  type TicketRow,
} from '../kitchen/states';

const {
  businesses,
  devices,
  diningTables,
  itemLocationOverrides,
  kitchenStations,
  kitchenTickets,
  locations,
  menuCategories,
  menuItems,
  onlineOrders,
  orderLines,
  orders,
} = schema;

const errors = {
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const deviceHeaders = z.object({ [DEVICE_TOKEN_HEADER]: z.string() });
const idParam = z.object({ id: uuidSchema });
const itemParam = z.object({ id: uuidSchema, lineId: uuidSchema });
const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** Recall looks this many finished tickets back for one that was not served yet. */
const RECALL_REACH = 50;

/** The API shape of tickets, with their order context and lines, in two queries. */
async function loadTickets(tx: Tx, rows: TicketRow[]): Promise<KitchenTicket[]> {
  if (rows.length === 0) return [];
  const orderRows = await tx
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      type: orders.type,
      serverName: sql<string>`coalesce(${orders.serverName}, ${orders.openedByName})`,
      tableName: diningTables.name,
    })
    .from(orders)
    .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
    .where(
      inArray(
        orders.id,
        rows.map((r) => r.orderId),
      ),
    );
  const order = new Map(orderRows.map((o) => [o.id, o]));
  // Online orders (pay at pickup): the guest's first name and the pickup time at the location.
  const onlineRows = await tx
    .select({
      orderId: onlineOrders.orderId,
      guestName: onlineOrders.guestName,
      pickupAt: onlineOrders.pickupAt,
      timezone: locations.timezone,
    })
    .from(onlineOrders)
    .innerJoin(locations, eq(locations.id, onlineOrders.locationId))
    .where(
      inArray(
        onlineOrders.orderId,
        rows.map((r) => r.orderId),
      ),
    );
  const online = new Map(
    onlineRows.map((r) => [
      r.orderId,
      {
        guestName: r.guestName.trim().split(/\s+/)[0] ?? r.guestName,
        pickupAt: r.pickupAt.toISOString(),
        pickupLabel: minuteLabel(localTime(r.pickupAt, r.timezone).minute),
      },
    ]),
  );
  const lineRows = await tx
    .select()
    .from(orderLines)
    .where(
      inArray(
        orderLines.ticketId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(orderLines.course), asc(orderLines.createdAt), asc(orderLines.id));
  return rows.map((t) => {
    const o = order.get(t.orderId);
    return {
      id: t.id,
      orderId: t.orderId,
      orderNumber: o?.orderNumber ?? 0,
      orderType: o?.type === 'takeaway' ? 'takeaway' : 'dine_in',
      tableName: o?.tableName ?? null,
      serverName: o?.serverName ?? null,
      stationId: t.stationId,
      status: t.status === 'done' ? 'done' : 'new',
      sentAt: t.sentAt.toISOString(),
      doneAt: iso(t.doneAt),
      online: online.get(t.orderId) ?? null,
      lines: lineRows
        .filter((l) => l.ticketId === t.id)
        .map((l) => ({
          id: l.id,
          name: l.name,
          quantity: l.quantity,
          course: l.course,
          seat: l.seat,
          note: l.note,
          modifiers: l.modifiers.map((m) => m.name),
          status: l.status as KitchenTicket['lines'][number]['status'],
          kitchen: l.kitchen,
        })),
    };
  });
}

/**
 * Kitchen display routes. A paired kitchen display (device kind `kds`) authenticates with its
 * device token; there is no staff sign-in on the kitchen screen. Everything is scoped to the
 * device's location.
 */
export const kitchenRoutes: FastifyPluginAsyncZod<{ db: Db; guestMail?: GuestMail }> = async (
  app,
  { db, guestMail },
) => {
  /** preHandler: a paired kitchen display (terminals cannot bump tickets). */
  const requireKds = async (req: FastifyRequest) => {
    await app.requireDevice(req);
    const d = req.device!;
    const [row] = await withTenant(db, d.orgId, (tx) =>
      tx.select({ kind: devices.kind }).from(devices).where(eq(devices.id, d.deviceId)),
    );
    if (row?.kind !== 'kds')
      throw forbidden('This needs a kitchen display', 'NOT_A_KITCHEN_DISPLAY');
  };

  /** One item of a ticket here changes: the answer is the ticket as it then is. `change` gives null when nothing does. */
  async function changeItem(
    req: FastifyRequest,
    { id, lineId }: z.infer<typeof itemParam>,
    change: (line: KitchenLineRecord, now: string) => LineKitchen | null,
    /** In the same step, when something changed. */
    also?: (tx: Tx, menuItemId: string | null) => Promise<void>,
  ): Promise<KitchenTicket> {
    const d = req.device!;
    const out = await withTenant(db, d.orgId, async (tx) => {
      await assertNotRelayOwned(tx, d.locationId);
      const ticket = await lockTicket(tx, d.locationId, id);
      const line = (await linesOfTickets(tx, [ticket.id])).find((l) => l.id === lineId);
      if (!line) throw notFound('This item moved to another ticket');
      const kitchen = change(kitchenLine(line), new Date().toISOString());
      if (!kitchen) return (await loadTickets(tx, [ticket]))[0]!;
      await also?.(tx, line.menuItemId);
      const updated = await changeItems(tx, ticket, new Map([[line.id, kitchen]]));
      return (await loadTickets(tx, [updated]))[0]!;
    });
    if (out.status === 'done') guestMail?.kick(d.orgId);
    return out;
  }

  app.get(
    '/kds/board',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary: 'Open tickets for this kitchen display’s location, oldest first',
        headers: deviceHeaders,
        response: { 200: kitchenBoardSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      return withTenant(db, d.orgId, async (tx) => {
        const [loc] = await tx
          .select({
            id: locations.id,
            name: locations.name,
            businessName: businesses.name,
            courseNames: businesses.courseNames,
            timezone: locations.timezone,
            dayRolloverHour: locations.dayRolloverHour,
          })
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, d.locationId));
        if (!loc) throw notFound('Location not found');

        const stations = await tx
          .select({ id: kitchenStations.id, name: kitchenStations.name })
          .from(kitchenStations)
          .where(
            and(eq(kitchenStations.businessId, d.businessId), eq(kitchenStations.isActive, true)),
          )
          .orderBy(asc(kitchenStations.sortOrder), asc(kitchenStations.name));

        // Tickets of cancelled orders leave the board; paid orders still need cooking.
        const open = await tx
          .select({
            ticket: kitchenTickets,
            order: { status: orders.status, tradingDay: orders.tradingDay },
          })
          .from(kitchenTickets)
          .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
          .where(
            and(
              eq(kitchenTickets.locationId, d.locationId),
              eq(kitchenTickets.status, 'new'),
              ne(orders.status, 'void'),
            ),
          )
          .orderBy(asc(kitchenTickets.sentAt), asc(kitchenTickets.id));

        const day = tradingDay(new Date(), loc.timezone, loc.dayRolloverHour);
        const [pace] = await tx
          .select({
            // One whose items were all cancelled has no time: the kitchen made nothing.
            done: sql<number>`count(${kitchenTickets.doneAt})::int`,
            avg: sql<
              number | null
            >`round(avg(extract(epoch from ${kitchenTickets.doneAt} - ${kitchenTickets.sentAt})))::int`,
          })
          .from(kitchenTickets)
          .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
          .where(
            and(
              eq(kitchenTickets.locationId, d.locationId),
              eq(kitchenTickets.status, 'done'),
              // Part of a ticket that moved to another bill was sent, and is counted, once.
              isNull(kitchenTickets.splitFromId),
              eq(orders.tradingDay, day),
            ),
          );

        const tickets = await loadTickets(
          tx,
          open.map((r) => r.ticket),
        );
        // Finished today on bills still open: what waits to be served.
        const finished = await tx
          .select({
            ticket: kitchenTickets,
            order: { status: orders.status, tradingDay: orders.tradingDay },
          })
          .from(orders)
          .innerJoin(kitchenTickets, eq(kitchenTickets.orderId, orders.id))
          .where(
            and(
              eq(orders.locationId, d.locationId),
              eq(orders.tradingDay, day),
              eq(orders.status, 'open'),
              eq(kitchenTickets.status, 'done'),
            ),
          );
        const lines = await linesOfTickets(
          tx,
          [...open, ...finished].map((r) => r.ticket.id),
        );
        return {
          location: { id: loc.id, name: loc.name, businessName: loc.businessName },
          courseNames: loc.courseNames,
          stations,
          tickets,
          doneToday: pace?.done ?? 0,
          averageTicketSeconds: pace?.avg ?? null,
          numbers: stationNumbers(
            stations,
            [...open, ...finished].map(({ ticket: t, order }): CountedTicket => ({
              stationId: t.stationId,
              status: t.status as CountedTicket['status'],
              sentAt: t.sentAt.toISOString(),
              doneAt: iso(t.doneAt),
              order,
              lines: lines.filter((l) => l.ticketId === t.id).map(kitchenLine),
            })),
            day,
            new Date(),
          ),
        };
      });
    },
  );

  app.post(
    '/kds/tickets/:id/bump',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary:
          'Make everything left on a ticket ready (another screen may already have bumped it); an item the waiter still has to answer about stays',
        headers: deviceHeaders,
        params: idParam,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      const out = await withTenant(db, d.orgId, async (tx) => {
        await assertNotRelayOwned(tx, d.locationId);
        const ticket = await lockTicket(tx, d.locationId, req.params.id);
        const updated =
          ticket.status === 'done'
            ? ticket
            : await changeItems(
                tx,
                ticket,
                bumpItems(
                  (await linesOfTickets(tx, [ticket.id])).map(kitchenLine),
                  new Date().toISOString(),
                ),
              );
        return (await loadTickets(tx, [updated]))[0]!;
      });
      // After the commit: the last ticket of an online order done = the guest's "ready" e-mail (in the background).
      guestMail?.kick(d.orgId);
      return out;
    },
  );

  app.post(
    '/kds/recall',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary:
          'Bring back the ticket finished last at this location: what the last tap or the bump made ready goes back',
        headers: deviceHeaders,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      return withTenant(db, d.orgId, async (tx) => {
        await assertNotRelayOwned(tx, d.locationId);
        const last = await tx
          .select({ id: kitchenTickets.id })
          .from(kitchenTickets)
          .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
          .where(
            and(
              eq(kitchenTickets.locationId, d.locationId),
              eq(kitchenTickets.status, 'done'),
              isNotNull(kitchenTickets.doneAt),
              ne(orders.status, 'void'),
            ),
          )
          .orderBy(desc(kitchenTickets.doneAt), desc(kitchenTickets.id))
          .limit(RECALL_REACH);
        for (const { id } of last) {
          const lines = (await linesOfTickets(tx, [id])).map(kitchenLine);
          // Served already: the one before it.
          if (!recallItems({ doneAt: null }, lines)) continue;
          const ticket = await lockTicket(tx, d.locationId, id);
          if (ticket.status !== 'done') continue;
          const back = recallItems(
            { doneAt: iso(ticket.doneAt) },
            (await linesOfTickets(tx, [id])).map(kitchenLine),
          );
          if (!back) continue;
          await saveKitchen(tx, back);
          const [updated] = await tx
            .update(kitchenTickets)
            .set({ status: 'new', doneAt: null })
            .where(eq(kitchenTickets.id, id))
            .returning();
          return (await loadTickets(tx, [updated!]))[0]!;
        }
        throw new AppError(404, 'NOTHING_TO_RECALL', 'No bumped ticket to bring back');
      });
    },
  );

  // ─── one item ───────────────────────────────────────────────────────────────

  app.post(
    '/kds/tickets/:id/lines/:lineId/state',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary:
          'One tap on an item (sent, preparing, ready) or its undo; when another screen was first, nothing changes',
        headers: deviceHeaders,
        params: itemParam,
        body: kitchenStepSchema,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) => changeItem(req, req.params, (line, now) => stepItem(line, req.body, now)),
  );

  app.post(
    '/kds/tickets/:id/lines/:lineId/cant-make',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary:
          'Tell the waiter that an item cannot be made, and mark it sold out if asked; it stays on the bill until they answer',
        headers: deviceHeaders,
        params: itemParam,
        body: cantMakeSchema,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      return changeItem(
        req,
        req.params,
        (line, now) => askItem(line, req.body, d.deviceName, now),
        async (tx, itemId) => {
          if (!req.body.soldOut || !itemId) return;
          await setAvailability(
            tx,
            { orgId: d.orgId, businessId: d.businessId, locationId: d.locationId, itemId },
            false,
          );
        },
      );
    },
  );

  app.post(
    '/kds/tickets/:id/lines/:lineId/cant-make/withdraw',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary: 'The item can be made after all: take the request to the waiter back',
        headers: deviceHeaders,
        params: itemParam,
        body: withdrawAskSchema,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) =>
      changeItem(req, req.params, (line, now) =>
        withdrawAsk(line, req.body.id, req.device!.deviceName, now),
      ),
  );

  async function kitchenItems(tx: Tx, d: DeviceContext) {
    const rows = await tx
      .select({
        id: menuItems.id,
        name: menuItems.name,
        categoryName: menuCategories.name,
        available: itemLocationOverrides.isAvailable,
      })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .leftJoin(
        itemLocationOverrides,
        and(
          eq(itemLocationOverrides.itemId, menuItems.id),
          eq(itemLocationOverrides.locationId, d.locationId),
        ),
      )
      .where(
        and(
          eq(menuItems.businessId, d.businessId),
          eq(menuItems.isActive, true),
          eq(menuCategories.isActive, true),
        ),
      )
      .orderBy(
        asc(menuCategories.sortOrder),
        asc(menuCategories.name),
        asc(menuItems.sortOrder),
        asc(menuItems.name),
      );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      categoryName: r.categoryName,
      isAvailable: r.available ?? true,
    }));
  }

  app.get(
    '/kds/items',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary: 'Menu items at this location and whether each is available',
        headers: deviceHeaders,
        response: { 200: z.object({ items: z.array(kitchenItemSchema) }), ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      return { items: await withTenant(db, d.orgId, (tx) => kitchenItems(tx, d)) };
    },
  );

  app.put(
    '/kds/items/:id/availability',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary: '86 an item at this location (or bring it back); the price is left as it is',
        headers: deviceHeaders,
        params: idParam,
        body: kitchenItemAvailabilitySchema,
        response: { 200: kitchenItemSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      return withTenant(db, d.orgId, async (tx) => {
        await assertNotRelayOwned(tx, d.locationId);
        const [item] = await tx
          .select({ id: menuItems.id })
          .from(menuItems)
          .where(and(eq(menuItems.id, req.params.id), eq(menuItems.businessId, d.businessId)));
        if (!item) throw notFound('Item not found');
        await setAvailability(
          tx,
          { orgId: d.orgId, businessId: d.businessId, locationId: d.locationId, itemId: item.id },
          req.body.isAvailable,
        );
        const found = (await kitchenItems(tx, d)).find((i) => i.id === item.id);
        if (!found) throw notFound('Item not found');
        return found;
      });
    },
  );
};
