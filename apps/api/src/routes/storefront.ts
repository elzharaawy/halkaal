import { schema } from '@tably/db/pg';
import {
  entitled,
  errorResponseSchema,
  renewTableCodesSchema,
  storefrontHoursInputSchema,
  storefrontInputSchema,
  storefrontSettingsSchema,
  storefrontSwitchesSchema,
  TABLE_ORDERS_RELAY_VERSION,
  tableCodesSchema,
  uuidSchema,
  type StorefrontSettings,
  overlappingPeriods,
  periodLabel,
  WEEKDAY_NAMES,
} from '@tably/domain';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import { loadSubscription, requireFeature } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';
import { currentCodes, makeMissingCodes, oldRelayOf, renewCodes } from '../online/table-requests';

const { storefronts, storefrontChanges, storefrontHours, locations, memberships, users } = schema;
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
  /** Tably's check for people is not set up here: no guest can order (`createHumanCheck`). */
  guestsCannotOrder: boolean,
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
  const lastChange = async (kind: 'pickup_orders' | 'table_orders') => {
    if (!sf) return null;
    const [c] = await tx
      .select({ byName: storefrontChanges.byName, at: storefrontChanges.createdAt })
      .from(storefrontChanges)
      .where(and(eq(storefrontChanges.storefrontId, sf.id), eq(storefrontChanges.kind, kind)))
      .orderBy(desc(storefrontChanges.createdAt), desc(storefrontChanges.id))
      .limit(1);
    return c ? { byName: c.byName, at: c.at.toISOString() } : null;
  };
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
          pickupOrders: sf.pickupOrders,
          tableOrders: sf.tableOrders,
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
    switched: {
      pickupOrders: await lastChange('pickup_orders'),
      tableOrders: await lastChange('table_orders'),
    },
    oldRelay: await oldRelayOf(tx, loc.id),
    guestsCannotOrder,
  };
}

/** HQ's storefront settings for a location (phase 7 slice 3): `storefront:manage`, business-wide. */
export const storefrontRoutes: FastifyPluginAsyncZod<{
  db: Db;
  guestsCannotOrder: boolean;
}> = async (app, { db, guestsCannotOrder }) => {
  const manage = app.requirePermission('storefront:manage');
  const settingsOf = (tx: Tx, req: FastifyRequest, loc: { id: string; name: string }) =>
    storefrontSettings(tx, req.user.org, loc, guestsCannotOrder);
  const nameOf = async (tx: Tx, membershipId: string) => {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  };
  /** The venue's storefront, held until the end: switches and codes change one at a time. */
  const lockedStorefront = async (tx: Tx, locationId: string) => {
    const [sf] = await tx
      .select()
      .from(storefronts)
      .where(eq(storefronts.locationId, locationId))
      .for('update');
    if (!sf) throw conflict('Set up the storefront first', 'NO_STOREFRONT');
    return sf;
  };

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
        return settingsOf(tx, req, loc);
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
        return settingsOf(tx, req, loc);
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
        return settingsOf(tx, req, loc);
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
          const settings = await settingsOf(tx, req, loc);
          if (settings.hours.weekly.length === 0)
            throw conflict('Add pickup hours before publishing', 'NO_HOURS');
        }
        await tx
          .update(storefronts)
          .set({ published: req.body.published, updatedAt: new Date() })
          .where(eq(storefronts.id, sf.id));
        return settingsOf(tx, req, loc);
      }),
  );

  app.put(
    '/locations/:locationId/storefront/switches',
    {
      preHandler: manage,
      // A feature check would keep somebody after a downgrade from turning orders off: turning on is checked below.
      schema: {
        tags: ['storefront'],
        summary: 'Turn pickup orders and orders from the table on or off',
        security: bearer,
        params,
        body: storefrontSwitchesSchema,
        response: { 200: storefrontSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        const sf = await lockedStorefront(tx, loc.id);
        const { pickupOrders, tableOrders } = req.body;
        if (pickupOrders || tableOrders) await requireFeature(tx, req.user.org, 'storefront');
        const by = await nameOf(tx, req.user.mid);
        const changes = [
          { kind: 'pickup_orders', from: sf.pickupOrders, to: pickupOrders },
          { kind: 'table_orders', from: sf.tableOrders, to: tableOrders },
        ].filter((c) => c.to !== undefined && c.to !== c.from);
        if (tableOrders && !sf.tableOrders) {
          const old = await oldRelayOf(tx, loc.id);
          if (old)
            throw conflict(
              `The Relay here is too old for orders from the table (${old}): update it to ${TABLE_ORDERS_RELAY_VERSION} first`,
              'RELAY_TOO_OLD',
            );
          await makeMissingCodes(tx, loc, by);
        }
        if (changes.length > 0) {
          await tx
            .update(storefronts)
            .set({
              pickupOrders: pickupOrders ?? sf.pickupOrders,
              tableOrders: tableOrders ?? sf.tableOrders,
              updatedAt: new Date(),
            })
            .where(eq(storefronts.id, sf.id));
          await tx.insert(storefrontChanges).values(
            changes.map((c) => ({
              orgId: req.user.org,
              storefrontId: sf.id,
              kind: c.kind,
              turnedOn: c.to!,
              byMembershipId: req.user.mid,
              byName: by,
            })),
          );
        }
        return settingsOf(tx, req, loc);
      }),
  );

  app.get(
    '/locations/:locationId/table-codes',
    {
      preHandler: manage,
      config: { feature: 'storefront' },
      schema: {
        tags: ['storefront'],
        summary: "The secret part of each table's QR address, while the venue takes table orders",
        security: bearer,
        params,
        response: { 200: tableCodesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        const [sf] = await tx.select().from(storefronts).where(eq(storefronts.locationId, loc.id));
        if (!sf?.tableOrders) return { on: false, codes: [] };
        // A table added since has none yet.
        await makeMissingCodes(tx, loc, await nameOf(tx, req.user.mid));
        return { on: true, codes: await currentCodes(tx, loc.id) };
      }),
  );

  app.post(
    '/locations/:locationId/table-codes/renew',
    {
      preHandler: manage,
      config: { feature: 'storefront' },
      schema: {
        tags: ['storefront'],
        summary: "Replace one table's code, or all of them: the printed ones stop working at once",
        security: bearer,
        params,
        body: renewTableCodesSchema,
        response: { 200: tableCodesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueFor(tx, req.user, req.params.locationId);
        const sf = await lockedStorefront(tx, loc.id);
        if (!sf.tableOrders)
          throw conflict('Turn orders from the table on first', 'TABLE_ORDERS_OFF');
        await renewCodes(tx, loc, await nameOf(tx, req.user.mid), req.body.tableId);
        return { on: true, codes: await currentCodes(tx, loc.id) };
      }),
  );
};
