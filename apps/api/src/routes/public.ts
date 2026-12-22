import { schema } from '@tably/db/pg';
import {
  entitled,
  errorResponseSchema,
  publicMenuSchema,
  publicStorefrontSchema,
  quoteRequestSchema,
  quoteSchema,
  RELAY_OFFLINE_AFTER_MS,
  SLUG_PATTERN,
  type PosMenu,
  type PublicMenu,
  type PublicStorefront,
} from '@tably/domain';
import { quoteOnlineOrder, type PickupRules } from '@tably/pos-core';
import { and, asc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { loadSubscription } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { AppError } from '../errors';
import { loadPosMenu } from './menu';

const { storefronts, storefrontHours, locations, businesses, menuItems, devices } = schema;

/** The resolved tenant of a published storefront. */
export interface PublicTenant {
  orgId: string;
  businessId: string;
  locationId: string;
  storefrontId: string;
}

/** Unknown, unpublished and paused storefronts all answer exactly this (§11: no enumeration help). */
export const storefrontNotFound = () => new AppError(404, 'NOT_FOUND', 'No such storefront');

const slugParam = z.object({ slug: z.string().max(64) });
/** Shared caches may keep the menu and hours for a short time; nothing with guest data is ever cached. */
const CACHE_PUBLIC = 'public, max-age=60';

/**
 * Find a published storefront by its address. The only cross-tenant read here is `public_storefront_by_slug()`
 * (published storefronts only); everything after runs inside `withTenant`, so RLS still applies. A storefront whose
 * organisation's plan has no storefront, or is read-only, is answered like an unknown one.
 */
export async function resolveStorefront<T>(
  db: Db,
  rawSlug: string,
  work: (tx: Tx, tenant: PublicTenant) => Promise<T>,
): Promise<T> {
  const slug = rawSlug.toLowerCase();
  if (!SLUG_PATTERN.test(slug)) throw storefrontNotFound();
  const found = await db.execute<{
    org_id: string;
    business_id: string;
    location_id: string;
    storefront_id: string;
  }>(
    sql`select org_id, business_id, location_id, storefront_id from public_storefront_by_slug(${slug})`,
  );
  const row = found.rows[0];
  if (!row) throw storefrontNotFound();
  const tenant = {
    orgId: row.org_id,
    businessId: row.business_id,
    locationId: row.location_id,
    storefrontId: row.storefront_id,
  };
  return withTenant(db, tenant.orgId, async (tx) => {
    const { state, plan } = await loadSubscription(tx, tenant.orgId).catch(() => {
      throw storefrontNotFound();
    });
    if (!entitled(state, plan, 'storefront', new Date())) throw storefrontNotFound();
    return work(tx, tenant);
  });
}

async function publicStorefront(tx: Tx, t: PublicTenant): Promise<PublicStorefront> {
  const [row] = await tx
    .select({
      sf: storefronts,
      locationName: locations.name,
      timezone: locations.timezone,
      currency: businesses.currency,
    })
    .from(storefronts)
    .innerJoin(locations, eq(locations.id, storefronts.locationId))
    .innerJoin(businesses, eq(businesses.id, storefronts.businessId))
    .where(eq(storefronts.id, t.storefrontId));
  if (!row) throw storefrontNotFound();
  // From yesterday (UTC), so a closed day still shows wherever "today" is in the location's time zone.
  const since = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const weekly = await tx
    .select()
    .from(storefrontHours)
    .where(and(eq(storefrontHours.storefrontId, t.storefrontId), isNull(storefrontHours.closedOn)))
    .orderBy(asc(storefrontHours.weekday), asc(storefrontHours.opensMinute));
  const closed = await tx
    .select({ day: storefrontHours.closedOn })
    .from(storefrontHours)
    .where(
      and(
        eq(storefrontHours.storefrontId, t.storefrontId),
        isNotNull(storefrontHours.closedOn),
        gte(storefrontHours.closedOn, since),
      ),
    )
    .orderBy(asc(storefrontHours.closedOn));
  // Built field by field: nothing reaches a guest that is not listed here (and in the response schema).
  return {
    slug: row.sf.slug,
    name: row.sf.displayName,
    locationName: row.locationName,
    description: row.sf.description,
    phone: row.sf.contactPhone,
    timezone: row.timezone,
    currency: row.currency,
    pickupLeadMinutes: row.sf.pickupLeadMinutes,
    tipsEnabled: row.sf.tipsEnabled,
    orderingOpen: await orderingOpen(tx, t),
    weekly: weekly.map((h) => ({
      weekday: h.weekday!,
      opensMinute: h.opensMinute!,
      closesMinute: h.closesMinute!,
    })),
    closedDays: closed.map((c) => c.day!).slice(0, 30),
  };
}

/** The location's POS menu (overrides applied, 86'd and archived items gone) minus items not shown online. */
async function onlineMenu(tx: Tx, t: PublicTenant): Promise<PosMenu> {
  const menu = await loadPosMenu(tx, t.locationId);
  const hidden = new Set(
    (
      await tx
        .select({ id: menuItems.id })
        .from(menuItems)
        .where(and(eq(menuItems.businessId, t.businessId), eq(menuItems.online, false)))
    ).map((r) => r.id),
  );
  return {
    ...menu,
    categories: menu.categories
      .map((c) => ({ ...c, items: c.items.filter((i) => !hidden.has(i.id)) }))
      .filter((c) => c.items.length > 0),
  };
}

/** What the storefront sells online; public fields only. */
export async function publicMenu(tx: Tx, t: PublicTenant): Promise<PublicMenu> {
  const menu = await onlineMenu(tx, t);
  return {
    categories: menu.categories.map((c) => ({
      id: c.id,
      name: c.name,
      items: c.items.map((i) => ({
        id: i.id,
        name: i.name,
        description: i.description,
        priceMinor: i.priceMinor,
        modifierGroups: i.modifierGroups.map((g) => ({
          id: g.id,
          name: g.name,
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          options: g.options.map((o) => ({
            id: o.id,
            name: o.name,
            priceDeltaMinor: o.priceDeltaMinor,
          })),
        })),
      })),
    })),
  };
}

/**
 * Whether the location takes online orders now. A Relay location only while its Relay is seen (§9): the kitchen
 * must get the order. A cloud location always.
 */
async function orderingOpen(tx: Tx, t: PublicTenant, now = Date.now()): Promise<boolean> {
  const [relay] = await tx
    .select({ lastSeenAt: devices.lastSeenAt })
    .from(devices)
    .where(
      and(
        eq(devices.locationId, t.locationId),
        eq(devices.kind, 'relay'),
        isNull(devices.revokedAt),
      ),
    )
    .limit(1);
  return (
    !relay || (!!relay.lastSeenAt && now - relay.lastSeenAt.getTime() <= RELAY_OFFLINE_AFTER_MS)
  );
}

/** Pickup rules of a storefront. Orders already in each slot join with online orders (slice 6). */
async function pickupRules(tx: Tx, t: PublicTenant, store: PublicStorefront): Promise<PickupRules> {
  const [sf] = await tx
    .select({ capacity: storefronts.slotCapacity })
    .from(storefronts)
    .where(eq(storefronts.id, t.storefrontId));
  return {
    weekly: store.weekly,
    closedDays: store.closedDays,
    timezone: store.timezone,
    leadMinutes: store.pickupLeadMinutes,
    slotCapacity: sf?.capacity ?? 1,
    taken: new Map(),
  };
}

const cached = (reply: FastifyReply) => reply.header('cache-control', CACHE_PUBLIC);

/**
 * The public API (`/api/v1/public/*`, phase 7 §11): no JWT, its own rate limits and response schemas, the tenant
 * resolved from the address. Every answer carries `nosniff` and a referrer policy; anything not marked cacheable is
 * `no-store`, errors included.
 */
export const publicRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    if (reply.statusCode >= 400 || !reply.getHeader('cache-control'))
      reply.header('cache-control', 'no-store');
    return payload;
  });

  const limits = { rateLimit: { max: 120, timeWindow: '1 minute' } };
  const errors = { 404: errorResponseSchema, 429: errorResponseSchema };

  app.get(
    '/public/storefronts/:slug',
    {
      config: limits,
      schema: {
        tags: ['public'],
        summary: 'A published storefront: name, pickup hours and lead time (no internal data)',
        params: slugParam,
        response: { 200: publicStorefrontSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await resolveStorefront(db, req.params.slug, publicStorefront);
      cached(reply);
      return out;
    },
  );

  app.post(
    '/public/storefronts/:slug/quotes',
    {
      // Per guest and storefront; a quote prices the whole basket, so it is limited harder than reads.
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (req: { ip: string; params: unknown }) =>
            `${req.ip}|${String((req.params as { slug?: string }).slug ?? '').toLowerCase()}`,
        },
      },
      bodyLimit: 32 * 1024,
      schema: {
        tags: ['public'],
        summary:
          'Price a basket from the menu (prices, tax per line, totals) and list the pickup slots',
        params: slugParam,
        body: quoteRequestSchema,
        response: {
          200: quoteSchema,
          400: errorResponseSchema,
          409: errorResponseSchema,
          ...errors,
        },
      },
    },
    async (req) =>
      resolveStorefront(db, req.params.slug, async (tx, t) => {
        if (!(await orderingOpen(tx, t)))
          throw new AppError(
            409,
            'LOCATION_OFFLINE',
            'Online ordering is paused at this restaurant right now',
          );
        const store = await publicStorefront(tx, t);
        return quoteOnlineOrder({
          menu: await onlineMenu(tx, t),
          lines: req.body.lines,
          pickup: await pickupRules(tx, t, store),
          pickupAt: req.body.pickupAt ?? null,
          now: new Date(),
        });
      }),
  );

  app.get(
    '/public/storefronts/:slug/menu',
    {
      config: limits,
      schema: {
        tags: ['public'],
        summary:
          'What the storefront sells online: names, descriptions, prices before tax, modifiers',
        params: slugParam,
        response: { 200: publicMenuSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await resolveStorefront(db, req.params.slug, publicMenu);
      cached(reply);
      return out;
    },
  );
};
