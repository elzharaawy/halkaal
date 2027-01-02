import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  itemAvailabilitySchema,
  kitchenItemAvailabilitySchema,
  uuidSchema,
} from '@tably/domain';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { setAvailability } from '../availability';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';
import { venueLink } from '../relay/link';

const { itemLocationOverrides, locations, menuCategories, menuItems } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });

/**
 * What is sold out at one location. Unlike the menu itself this is that location's daily business, so its own manager
 * may change it. It is HQ data, so it works at a Relay location too: the Relay takes it with its next HQ copy.
 */
export const availabilityRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('menu:manage');

  async function venue(tx: Tx, req: FastifyRequest) {
    const { locationId } = req.params as { locationId: string };
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(req.user, loc);
    await assertVenue(tx, loc.id);
    return loc;
  }

  app.get(
    '/locations/:locationId/item-availability',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'The items a location sells and which are sold out there',
        security: bearer,
        params: locationParam,
        response: { 200: itemAvailabilitySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req);
        const rows = await tx
          .select({
            id: menuItems.id,
            name: menuItems.name,
            categoryName: menuCategories.name,
            online: menuItems.online,
            isAvailable: itemLocationOverrides.isAvailable,
            changedAt: itemLocationOverrides.availabilityAt,
          })
          .from(menuItems)
          .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
          .leftJoin(
            itemLocationOverrides,
            and(
              eq(itemLocationOverrides.itemId, menuItems.id),
              eq(itemLocationOverrides.locationId, loc.id),
            ),
          )
          .where(
            and(
              eq(menuItems.businessId, loc.businessId),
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
        return {
          items: rows.map((r) => ({
            ...r,
            isAvailable: r.isAvailable ?? true,
            changedAt: r.changedAt?.toISOString() ?? null,
          })),
          link: await venueLink(tx, loc.id),
        };
      }),
  );

  app.put(
    '/locations/:locationId/items/:itemId/availability',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Mark an item sold out at a location, or back on sale; its price is left as it is',
        security: bearer,
        params: locationParam.extend({ itemId: uuidSchema }),
        body: kitchenItemAvailabilitySchema,
        response: { 200: kitchenItemAvailabilitySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venue(tx, req);
        const [item] = await tx
          .select({ id: menuItems.id })
          .from(menuItems)
          .where(
            and(eq(menuItems.id, req.params.itemId), eq(menuItems.businessId, loc.businessId)),
          );
        if (!item) throw notFound('Item not found');
        await setAvailability(
          tx,
          {
            orgId: req.user.org,
            businessId: loc.businessId,
            locationId: loc.id,
            itemId: item.id,
          },
          req.body.isAvailable,
        );
        return { isAvailable: req.body.isAvailable };
      }),
  );
};
