import { schema } from '@tably/db/pg';
import {
  bumpTicketSchema,
  cantMakeSchema,
  errorResponseSchema,
  kitchenBoardSchema,
  kitchenItemAvailabilitySchema,
  kitchenItemSchema,
  kitchenStepSchema,
  kitchenTicketSchema,
  ticketStepsSchema,
  uuidSchema,
  withdrawAskSchema,
  type KitchenTicket,
  type LineKitchen,
} from '@tably/domain';
import { askItem, stepItem, stepItems, withdrawAsk, type KitchenLineRecord } from '@tably/pos-core';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertNotRelayOwned } from '../relay/owned';
import { setAvailability } from '../availability';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { DEVICE_TOKEN_HEADER, type DeviceContext } from '../plugins/auth';
import { type GuestMail } from '../online/guest-mail';
import { loadKitchenBoardCore, loadTickets, recallLatestTicket } from '../kitchen/board';
import {
  bumpTicket,
  changeItems,
  kitchenLine,
  linesOfTickets,
  lockTicket,
} from '../kitchen/states';

const { devices, itemLocationOverrides, menuCategories, menuItems } = schema;

const errors = {
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const deviceHeaders = z.object({ [DEVICE_TOKEN_HEADER]: z.string() });
const idParam = z.object({ id: uuidSchema });
const itemParam = z.object({ id: uuidSchema, lineId: uuidSchema });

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
        const core = await loadKitchenBoardCore(tx, d.locationId, new Date());
        return {
          location: {
            id: core.location.id,
            name: core.location.name,
            businessName: core.location.businessName,
          },
          courseNames: core.courseNames,
          stations: core.stations,
          tickets: core.tickets,
          toBump: await loadTickets(tx, core.toBump),
          doneToday: core.doneToday,
          averageTicketSeconds: core.averageTicketSeconds,
          numbers: core.numbers,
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
          'Take a finished ticket off the kitchen screen (another screen may already have done so). Without `ready` everything left becomes ready first; an item the waiter still has to answer about stays',
        headers: deviceHeaders,
        params: idParam,
        // A screen from before the three lanes sends nothing.
        body: bumpTicketSchema.nullish(),
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      const out = await withTenant(db, d.orgId, async (tx) => {
        await assertNotRelayOwned(tx, d.locationId);
        const ticket = await lockTicket(tx, d.locationId, req.params.id);
        const updated = await bumpTicket(tx, ticket, { onlyReady: req.body?.ready ?? false });
        return (await loadTickets(tx, [updated]))[0]!;
      });
      // After the commit: the last ticket of an online order done = the guest's "ready" e-mail (in the background).
      guestMail?.kick(d.orgId);
      return out;
    },
  );

  app.post(
    '/kds/tickets/:id/steps',
    {
      preValidation: requireKds,
      schema: {
        tags: ['kitchen'],
        summary:
          'Start or finish cooking a whole ticket: every item’s step carries what the screen showed',
        headers: deviceHeaders,
        params: idParam,
        body: ticketStepsSchema,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) => {
      const d = req.device!;
      const out = await withTenant(db, d.orgId, async (tx) => {
        await assertNotRelayOwned(tx, d.locationId);
        const ticket = await lockTicket(tx, d.locationId, req.params.id);
        const lines = (await linesOfTickets(tx, [ticket.id])).map(kitchenLine);
        const changes = stepItems(lines, req.body.steps, new Date().toISOString());
        return (await loadTickets(tx, [await changeItems(tx, ticket, changes)]))[0]!;
      });
      if (out.status === 'done') guestMail?.kick(d.orgId);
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
          'Bring back the ticket bumped last at this location, its items still ready; not one that was served completely',
        headers: deviceHeaders,
        response: { 200: kitchenTicketSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.device!.orgId, (tx) => recallLatestTicket(tx, req.device!.locationId)),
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
