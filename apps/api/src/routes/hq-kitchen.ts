import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  hqKitchenAskedSchema,
  hqKitchenBoardSchema,
  ticketStepsSchema,
  kitchenTicketSchema,
  uuidSchema,
  type HqKitchenCommand,
} from '@tably/domain';
import { hqItems } from '@tably/pos-core';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';
import {
  loadKitchenBoardCore,
  loadTickets,
  recallLatestTicket,
  stationPace,
} from '../kitchen/board';
import { askRelay, latestAsked, noteWatching, relayTooOld } from '../kitchen/hq-commands';
import {
  bumpTicket,
  changeItems,
  kitchenLine,
  linesOfTickets,
  lockTicket,
} from '../kitchen/states';
import type { GuestMail } from '../online/guest-mail';
import { memberName } from '../orders/moves';
import { venueLink } from '../relay/link';

const { itemLocationOverrides, kitchenStations, kitchenTickets, locations, menuCategories } =
  schema;
const { menuItems } = schema;

const errors = {
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
/** 200: done, the ticket as it now is. 202: the location's Relay was asked, and will do it in a moment. */
const answers = { 200: kitchenTicketSchema, 202: hqKitchenAskedSchema, ...errors };
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });
const ticketParam = locationParam.extend({ ticketId: uuidSchema });

/**
 * HQ's kitchen pages (docs/design/kitchen): what the kitchen screen shows, and its taps by somebody signed in to HQ
 * (`pos:use` at the location). The rules are the kitchen screen's own (`hqItems`), nothing here changes a bill's version,
 * the books or stock, and at a location with a Relay the Relay makes the change.
 */
export const hqKitchenRoutes: FastifyPluginAsyncZod<{ db: Db; guestMail?: GuestMail }> = async (
  app,
  { db, guestMail },
) => {
  // For HQ only: a till's PIN session has the kitchen's own screens.
  const usePos = app.requirePermission('pos:use');

  async function venue(tx: Tx, req: FastifyRequest, id: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, id));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(req.user, loc);
    await assertVenue(tx, loc.id);
    return loc;
  }

  app.get(
    '/locations/:locationId/kitchen-board',
    {
      preHandler: usePos,
      schema: {
        tags: ['kitchen'],
        summary:
          'The kitchen’s tickets, its stations, what is sold out, and taps in HQ that wait for the Relay',
        security: bearer,
        params: locationParam,
        response: { 200: hqKitchenBoardSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req, req.params.locationId);
        const now = new Date();
        const core = await loadKitchenBoardCore(tx, loc.id, now);
        const link = await venueLink(tx, loc.id);
        const soldOut = await tx
          .select({
            id: menuItems.id,
            name: menuItems.name,
            categoryName: menuCategories.name,
            stationName: kitchenStations.name,
            since: itemLocationOverrides.availabilityAt,
          })
          .from(itemLocationOverrides)
          .innerJoin(menuItems, eq(menuItems.id, itemLocationOverrides.itemId))
          .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
          .leftJoin(
            kitchenStations,
            and(eq(kitchenStations.id, menuItems.stationId), eq(kitchenStations.isActive, true)),
          )
          .where(
            and(
              eq(itemLocationOverrides.locationId, loc.id),
              eq(itemLocationOverrides.isAvailable, false),
              eq(menuItems.isActive, true),
              eq(menuCategories.isActive, true),
            ),
          )
          .orderBy(asc(itemLocationOverrides.availabilityAt), asc(menuItems.name));
        const asked = link === 'cloud' ? [] : await latestAsked(tx, loc.id);
        const tooOld = link !== 'cloud' && (await relayTooOld(tx, loc.id));
        if (link !== 'cloud') await noteWatching(tx, loc.id);
        return {
          now: now.toISOString(),
          link,
          relayTooOld: tooOld,
          location: {
            id: core.location.id,
            name: core.location.name,
            businessName: core.location.businessName,
            timezone: core.location.timezone,
          },
          courseNames: core.courseNames,
          stations: core.stations,
          tickets: core.tickets,
          olderTicketIds: core.olderTicketIds,
          readyTickets: await loadTickets(tx, core.ready),
          toBump: await loadTickets(tx, core.toBump),
          doneToday: core.doneToday,
          averageTicketSeconds: core.averageTicketSeconds,
          stationPace: await stationPace(tx, core),
          soldOutItems: soldOut.map((r) => ({ ...r, since: r.since?.toISOString() ?? null })),
          asked,
        };
      }),
  );

  /** One button on one ticket: made here, or asked of the location's Relay. */
  async function change(
    req: FastifyRequest,
    reply: FastifyReply,
    { locationId, ticketId }: z.infer<typeof ticketParam>,
    action: Exclude<HqKitchenCommand['action'], 'recall'>,
    steps: HqKitchenCommand['steps'] = null,
  ) {
    const { org, mid } = req.user;
    const out = await withTenant(db, org, async (tx) => {
      const loc = await venue(tx, req, locationId);
      const by = { membershipId: mid, name: await memberName(tx, mid) };
      if ((await venueLink(tx, loc.id)) !== 'cloud') {
        const [known] = await tx
          .select({ id: kitchenTickets.id })
          .from(kitchenTickets)
          .where(and(eq(kitchenTickets.id, ticketId), eq(kitchenTickets.locationId, loc.id)));
        if (!known) throw notFound('Ticket not found');
        const place = { orgId: org, businessId: loc.businessId, locationId: loc.id };
        return { asked: await askRelay(tx, place, { action, ticketId, steps, by }) };
      }
      const ticket = await lockTicket(tx, loc.id, ticketId);
      const lines = (await linesOfTickets(tx, [ticket.id])).map(kitchenLine);
      const updated =
        action === 'bump'
          ? await bumpTicket(tx, ticket)
          : await changeItems(
              tx,
              ticket,
              hqItems({ action, steps }, lines, by.name, new Date().toISOString()),
            );
      return { ticket: (await loadTickets(tx, [updated]))[0]! };
    });
    if (out.asked) return reply.code(202).send(out.asked);
    // After the commit: the last ticket of an online order done = the guest's "ready" e-mail (in the background).
    if (out.ticket.status === 'done' && action !== 'served') guestMail?.kick(org);
    return reply.code(200).send(out.ticket);
  }

  app.post(
    '/locations/:locationId/kitchen-tickets/:ticketId/steps',
    {
      preHandler: usePos,
      schema: {
        tags: ['kitchen'],
        summary: 'Start cooking, or mark ready: every item’s step carries what the page showed',
        security: bearer,
        params: ticketParam,
        body: ticketStepsSchema,
        response: answers,
      },
    },
    async (req, reply) => change(req, reply, req.params, 'steps', req.body.steps),
  );

  app.post(
    '/locations/:locationId/kitchen-tickets/:ticketId/bump',
    {
      preHandler: usePos,
      schema: {
        tags: ['kitchen'],
        summary:
          'Make everything left on a ticket ready and take it off the kitchen screen; an item the waiter still has to answer about stays',
        security: bearer,
        params: ticketParam,
        response: answers,
      },
    },
    async (req, reply) => change(req, reply, req.params, 'bump'),
  );

  app.post(
    '/locations/:locationId/kitchen-tickets/:ticketId/served',
    {
      preHandler: usePos,
      schema: {
        tags: ['kitchen'],
        summary: 'Everything ready on a ticket was served, by whoever is signed in',
        security: bearer,
        params: ticketParam,
        response: answers,
      },
    },
    async (req, reply) => change(req, reply, req.params, 'served'),
  );

  app.post(
    '/locations/:locationId/kitchen-recall',
    {
      preHandler: usePos,
      schema: {
        tags: ['kitchen'],
        summary: 'Bring back the ticket bumped last at this location, its items still ready',
        security: bearer,
        params: locationParam,
        response: answers,
      },
    },
    async (req, reply) => {
      const { org, mid } = req.user;
      const out = await withTenant(db, org, async (tx) => {
        const loc = await venue(tx, req, req.params.locationId);
        if ((await venueLink(tx, loc.id)) === 'cloud')
          return { ticket: await recallLatestTicket(tx, loc.id) };
        const by = { membershipId: mid, name: await memberName(tx, mid) };
        const place = { orgId: org, businessId: loc.businessId, locationId: loc.id };
        return {
          asked: await askRelay(tx, place, { action: 'recall', ticketId: null, steps: null, by }),
        };
      });
      return out.asked ? reply.code(202).send(out.asked) : reply.code(200).send(out.ticket);
    },
  );
};
