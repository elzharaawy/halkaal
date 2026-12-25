import { schema } from '@tably/db/pg';
import {
  entitled,
  errorResponseSchema,
  storefrontHoursInputSchema,
  storefrontInputSchema,
  storefrontSettingsSchema,
  uuidSchema,
  type StorefrontSettings,
  overlappingPeriods,
  periodLabel,
  WEEKDAY_NAMES,
} from '@tably/domain';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import { loadSubscription, requireFeature } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';

const { storefronts, storefrontHours, locations } = schema;
const bearer = [{ bearerAuth: [] }];
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const params = z.object({ locationId: uuidSchema });

async function venueFor(tx: Tx, c: AccessClaims, locationId: string) {
  const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
  if (!loc) throw notFound('Location not found');
  // Storefront settings are business-wide like the menu (§8); location managers only pause orders (slice 6).
  assertBusinessWide(c, loc.businessId);
  await assertVenue(tx, loc.id);
  return loc;
}

export async function storefrontSettings(
  tx: Tx,
  orgId: string,
  loc: { id: string; name: string },
): Promise<StorefrontSettings> {
  const [sf] = await tx.select().from(storefronts).where(eq(storefronts.locationId, loc.id));
  const hours = sf
    ? await tx
        .select()
        .from(storefrontHours)
        .where(eq(storefrontHours.storefrontId, sf.id))
        .orderBy(
          asc(storefrontHours.weekday),
          asc(storefrontHours.opensMinute),
          asc(storefrontHours.closedOn),
        )
    : [];
  const { state, plan } = await loadSubscription(tx, orgId);
  return {
    locationId: loc.id,
    locationName: loc.name,
    storefront: sf
      ? {
          id: sf.id,
          slug: sf.slug,
          published: sf.published,
          displayName: sf.displayName,
          description: sf.description,
          pickupLeadMinutes: sf.pickupLeadMinutes,
          slotCapacity: sf.slotCapacity,
          tipsEnabled: sf.tipsEnabled,
          contactPhone: sf.contactPhone,
        }
      : null,
    hours: {
      weekly: hours
        .filter((h) => h.closedOn === null)
        .map((h) => ({
          weekday: h.weekday!,
          opensMinute: h.opensMinute!,
          closesMinute: h.closesMinute!,
        })),
      closedDays: hours.filter((h) => h.closedOn !== null).map((h) => h.closedOn!),
    },
    entitled: entitled(state, plan, 'storefront', new Date()),
  };
}

/** HQ's storefront settings for a location (phase 7 slice 3): `storefront:manage`, business-wide. */
export const storefrontRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('storefront:manage');

  app.get(
    '/locations/:locationId/storefront',
    {
      preHandler: manage,
      config: { feature: 'storefront' },
      schema: {
        tags: ['storefront'],
        summary: "A location's storefront settings and pickup hours",
        security: bearer,
        params,
        response: { 200: storefrontSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        return storefrontSettings(tx, req.user.org, loc);
      }),
  );

  app.put(
    '/locations/:locationId/storefront',
    {
      preHandler: manage,
      config: { feature: 'storefront' },
      schema: {
        tags: ['storefront'],
        summary:
          'Set up or change the storefront: web address, name shown, pickup lead time, capacity, tips',
        security: bearer,
        params,
        body: storefrontInputSchema,
        response: { 200: storefrontSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        const b = req.body;
        const values = {
          slug: b.slug,
          displayName: b.displayName,
          description: b.description ?? null,
          pickupLeadMinutes: b.pickupLeadMinutes,
          slotCapacity: b.slotCapacity,
          tipsEnabled: b.tipsEnabled,
          contactPhone: b.contactPhone ?? null,
        };
        try {
          await tx
            .insert(storefronts)
            .values({
              orgId: req.user.org,
              businessId: loc.businessId,
              locationId: loc.id,
              ...values,
            })
            .onConflictDoUpdate({
              target: storefronts.locationId,
              set: { ...values, updatedAt: new Date() },
            });
        } catch (error) {
          if (isUniqueViolation(error))
            throw conflict('That web address is taken: choose another', 'SLUG_TAKEN');
          throw error;
        }
        return storefrontSettings(tx, req.user.org, loc);
      }),
  );

  app.put(
    '/locations/:locationId/storefront/hours',
    {
      preHandler: manage,
      config: { feature: 'storefront' },
      schema: {
        tags: ['storefront'],
        summary: 'Replace the weekly pickup hours and closed days',
        security: bearer,
        params,
        body: storefrontHoursInputSchema,
        response: { 200: storefrontSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        const [sf] = await tx.select().from(storefronts).where(eq(storefronts.locationId, loc.id));
        if (!sf) throw conflict('Set up the storefront first', 'NO_STOREFRONT');
        const { weekly, closedDays } = req.body;
        const clash = overlappingPeriods(weekly);
        if (clash)
          throw conflict(
            `Opening hours overlap: ${WEEKDAY_NAMES[clash[0].weekday]} ${periodLabel(clash[0])} and ${WEEKDAY_NAMES[clash[1].weekday]} ${periodLabel(clash[1])}`,
            'HOURS_OVERLAP',
          );
        await tx.delete(storefrontHours).where(eq(storefrontHours.storefrontId, sf.id));
        const rows = [
          ...weekly.map((p) => ({ ...p, closedOn: null })),
          ...[...new Set(closedDays)].map((d) => ({
            weekday: null,
            opensMinute: null,
            closesMinute: null,
            closedOn: d,
          })),
        ];
        if (rows.length > 0)
          await tx
            .insert(storefrontHours)
            .values(rows.map((r) => ({ ...r, orgId: req.user.org, storefrontId: sf.id })));
        return storefrontSettings(tx, req.user.org, loc);
      }),
  );

  app.post(
    '/locations/:locationId/storefront/publish',
    {
      preHandler: manage,
      schema: {
        tags: ['storefront'],
        summary: 'Publish or unpublish the storefront',
        security: bearer,
        params,
        body: z.object({ published: z.boolean() }),
        response: { 200: storefrontSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        const [sf] = await tx.select().from(storefronts).where(eq(storefronts.locationId, loc.id));
        if (!sf) throw conflict('Set up the storefront first', 'NO_STOREFRONT');
        if (req.body.published) {
          await requireFeature(tx, req.user.org, 'storefront');
          const settings = await storefrontSettings(tx, req.user.org, loc);
          if (settings.hours.weekly.length === 0)
            throw conflict('Add pickup hours before publishing', 'NO_HOURS');
        }
        await tx
          .update(storefronts)
          .set({ published: req.body.published, updatedAt: new Date() })
          .where(eq(storefronts.id, sf.id));
        return storefrontSettings(tx, req.user.org, loc);
      }),
  );
};
