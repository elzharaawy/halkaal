import { schema } from '@tably/db/pg';
import {
  addDays,
  errorResponseSchema,
  INVENTORY_METHOD_LABEL,
  inventoryMethodPageSchema,
  methodChangeInputSchema,
  monthDays,
  uuidSchema,
  type InventoryMethod,
  type InventoryMethodPage,
  type MethodChange,
  type MethodChangeStatus,
} from '@tably/domain';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import { venueDay } from '../stock/closings';
import { holdMethodForChange } from '../stock/costing';
import { changeState, notReadyForSimple, type MethodChangeRow } from '../stock/method-change';

const { businesses, inventoryMethodChanges, locations, memberships, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const HISTORY_SHOWN = 50;

const dto = (c: MethodChangeRow): MethodChange => ({
  id: c.id,
  from: c.fromMethod as InventoryMethod,
  to: c.toMethod as InventoryMethod,
  firstDay: c.firstDay,
  status: c.status as MethodChangeStatus,
  byName: c.createdByName,
  createdAt: c.createdAt.toISOString(),
  endedByName: c.endedByName,
  endedAt: c.endedAt?.toISOString() ?? null,
});

/** The inventory accounting method and changing it (docs/phase-8-plan.md §9). `inventory:method`, for the whole business. */
export const inventoryMethodRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const method = app.requirePermission('inventory:method');

  async function businessOf(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx.select().from(businesses).where(eq(businesses.id, id));
    if (!row) throw notFound('Business not found');
    assertBusinessWide(c, id);
    return row;
  }
  async function nameOf(tx: Tx, c: AccessClaims) {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, c.mid));
    return row?.name ?? 'Staff';
  }

  /** The next three months, by the venue that is furthest into its day. */
  async function firstDays(tx: Tx, businessId: string) {
    const all = await tx.select().from(locations).where(eq(locations.businessId, businessId));
    const now = new Date();
    let day =
      all
        .map((l) => venueDay(l, now))
        .sort()
        .at(-1) ?? now.toISOString().slice(0, 10);
    const out: string[] = [];
    for (let i = 0; i < 3; i++) {
      day = addDays(monthDays(day.slice(0, 7)).to, 1);
      out.push(day);
    }
    return out;
  }

  async function page(tx: Tx, businessId: string): Promise<InventoryMethodPage> {
    const [business] = await tx.select().from(businesses).where(eq(businesses.id, businessId));
    const rows = await tx
      .select()
      .from(inventoryMethodChanges)
      .where(eq(inventoryMethodChanges.businessId, businessId))
      .orderBy(desc(inventoryMethodChanges.createdAt), desc(inventoryMethodChanges.id))
      .limit(HISTORY_SHOWN);
    const open = rows.find((r) => r.status === 'scheduled');
    const state = open ? await changeState(tx, open) : null;
    return {
      businessId,
      method: business!.inventoryMethod as InventoryMethod,
      since:
        rows
          .filter((r) => r.status === 'applied')
          .map((r) => r.firstDay)
          .sort()
          .at(-1) ?? null,
      change:
        open && state
          ? {
              ...dto(open),
              lastDay: state.lastDay,
              until: state.until,
              locked: state.locked,
              venues: state.venues
                .filter((v) => v.counts)
                .map((v) => ({
                  locationId: v.venue.id,
                  name: v.venue.name,
                  over: v.over,
                  posted: v.posted,
                  of: v.of,
                  missing: v.missing,
                  relayBehind: v.relayBehind,
                })),
            }
          : null,
      history: rows.filter((r) => r.status !== 'scheduled').map(dto),
      firstDays: await firstDays(tx, businessId),
      notReadyForSimple: await notReadyForSimple(tx, businessId),
    };
  }

  app.get(
    '/businesses/:businessId/inventory-method',
    {
      preHandler: method,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'How food cost reaches the books, the change under way and earlier ones',
        security: bearer,
        params: businessParam,
        response: { 200: inventoryMethodPageSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await businessOf(tx, req.user, req.params.businessId);
        return page(tx, req.params.businessId);
      }),
  );

  app.post(
    '/businesses/:businessId/inventory-method/changes',
    {
      preHandler: method,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Change the method from the first day of a coming month; it happens once every place is closed for the day before',
        security: bearer,
        params: businessParam,
        body: methodChangeInputSchema,
        response: { 201: inventoryMethodPageSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const business = await businessOf(tx, req.user, req.params.businessId);
        await holdMethodForChange(tx, business.id);
        const [now] = await tx.select().from(businesses).where(eq(businesses.id, business.id));
        const { method: to, firstDay } = req.body;
        const underWay = () =>
          conflict('A change is under way already: call it off first', 'CHANGE_UNDER_WAY');
        const [open] = await tx
          .select({ id: inventoryMethodChanges.id })
          .from(inventoryMethodChanges)
          .where(
            and(
              eq(inventoryMethodChanges.businessId, business.id),
              eq(inventoryMethodChanges.status, 'scheduled'),
            ),
          );
        if (open) throw underWay();
        if (now!.inventoryMethod === to)
          throw conflict(`The method is ${INVENTORY_METHOD_LABEL[to]} already`, 'SAME_METHOD');
        if (!(await firstDays(tx, business.id)).includes(firstDay))
          throw new AppError(
            400,
            'BAD_DATE',
            'Choose the first day of one of the next three months',
          );
        if (to === 'simple') {
          const [bad] = await notReadyForSimple(tx, business.id);
          if (bad)
            throw conflict(
              `${bad.name} is not set up for Simple: ${bad.problems.join('. ')}`,
              'PLACES_NOT_READY',
            );
        }
        try {
          await tx.insert(inventoryMethodChanges).values({
            orgId: business.orgId,
            businessId: business.id,
            fromMethod: now!.inventoryMethod,
            toMethod: to,
            firstDay,
            createdByName: await nameOf(tx, req.user),
            byMembershipId: req.user.mid,
          });
        } catch (err) {
          if (isUniqueViolation(err)) throw underWay();
          throw err;
        }
        return page(tx, business.id);
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/inventory-method-changes/:id/cancel',
    {
      preHandler: method,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Call off a change that has not happened yet; it is kept in the history',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: inventoryMethodPageSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [seen] = await tx
          .select()
          .from(inventoryMethodChanges)
          .where(eq(inventoryMethodChanges.id, req.params.id));
        if (!seen) throw notFound('Change not found');
        await businessOf(tx, req.user, seen.businessId);
        await holdMethodForChange(tx, seen.businessId);
        const [row] = await tx
          .update(inventoryMethodChanges)
          .set({
            status: 'cancelled',
            endedAt: new Date(),
            endedByName: await nameOf(tx, req.user),
          })
          .where(
            and(
              eq(inventoryMethodChanges.id, seen.id),
              eq(inventoryMethodChanges.status, 'scheduled'),
            ),
          )
          .returning();
        if (!row) throw conflict('This change is over already', 'ALREADY_DONE');
        return page(tx, seen.businessId);
      }),
  );
};
