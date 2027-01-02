import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  myLeaveQuerySchema,
  myLeaveRequestSchema,
  myLeaveSchema,
  tradingDay,
  uuidSchema,
  type MyLeaveRequest,
} from '@tably/domain';
import { and, eq, isNull, or } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { askForLeave, myLeave } from '../leave/requests';
import { lockedFrom } from './timesheets';

const { locations, memberships, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

async function placeOf(tx: Tx, locationId: string) {
  const [place] = await tx.select().from(locations).where(eq(locations.id, locationId));
  if (!place) throw notFound('Location not found');
  return place;
}

/** Ask for leave for oneself, at the terminal's location; an approver decides it in HQ like any other. */
async function ask(db: Db, orgId: string, locationId: string, mid: string, b: MyLeaveRequest) {
  try {
    return await withTenant(db, orgId, async (tx) => {
      const place = await placeOf(tx, locationId);
      const [me] = await tx
        .select({ name: users.displayName })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.id, mid),
            eq(memberships.isActive, true),
            eq(users.isActive, true),
            // They work here: at this location, or at all of the business's or the organisation's.
            or(
              eq(memberships.locationId, place.id),
              and(
                isNull(memberships.locationId),
                or(isNull(memberships.businessId), eq(memberships.businessId, place.businessId)),
              ),
            ),
          ),
        );
      if (!me) throw notFound('Staff member not found');
      await askForLeave(tx, {
        id: b.id,
        orgId,
        businessId: place.businessId,
        locationId: place.id,
        membershipId: mid,
        policyId: b.policyId,
        startsOn: b.startsOn,
        endsOn: b.endsOn,
        seconds: b.seconds,
        note: b.note ?? null,
        requestedByMembershipId: mid,
        requestedByName: me.name,
        today: tradingDay(new Date(), place.timezone, place.dayRolloverHour),
      });
      return myLeave(tx, place, mid, {});
    });
  } catch (e) {
    throw lockedFrom(e) ?? e;
  }
}

/**
 * Leave on the terminal: a person signed in with their PIN sees their own balances and requests and asks for leave.
 * Nobody else's, and nothing is decided here.
 */
export const terminalLeaveRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const staffOnTerminal = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (req.user.typ !== 'staff' || !req.user.lid || !req.user.did)
      throw forbidden('Ask for leave on the location’s terminal, or in HQ', 'NOT_ON_TERMINAL');
  };

  app.get(
    '/terminal/leave',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary: 'Your own leave: balances, requests, and your rota shifts on the days given',
        security: bearer,
        querystring: myLeaveQuerySchema,
        response: { 200: myLeaveSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        myLeave(tx, await placeOf(tx, req.user.lid!), req.user.mid, req.query),
      ),
  );

  app.post(
    '/terminal/leave-requests',
    {
      preHandler: staffOnTerminal,
      schema: {
        tags: ['terminal'],
        summary:
          'Ask for leave for yourself; it waits for an approver (the same id again is the same request)',
        security: bearer,
        body: myLeaveRequestSchema,
        response: { 201: myLeaveSchema, ...errors },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await ask(db, req.user.org, req.user.lid!, req.user.mid, req.body)),
  );
};

/** The same for a Relay's signed requests, for the person signed in on one of its tablets. */
export const relayLeaveRoutes: FastifyPluginAsyncZod<{
  db: Db;
  requireRelay: (req: FastifyRequest) => Promise<void>;
}> = async (app, { db, requireRelay }) => {
  const params = z.object({ membershipId: uuidSchema });

  app.get(
    '/relay/staff/:membershipId/leave',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: "The leave of somebody signed in at the Relay's location",
        params,
        querystring: myLeaveQuerySchema,
        response: { 200: myLeaveSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) =>
        myLeave(tx, await placeOf(tx, req.relay!.locationId), req.params.membershipId, req.query),
      ),
  );

  app.post(
    '/relay/staff/:membershipId/leave-requests',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: "Leave asked for by somebody signed in at the Relay's location",
        params,
        body: myLeaveRequestSchema,
        response: { 201: myLeaveSchema, ...errors },
      },
    },
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await ask(db, req.relay!.orgId, req.relay!.locationId, req.params.membershipId, req.body),
        ),
  );
};
