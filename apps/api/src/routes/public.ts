import { schema } from '@tably/db/pg';
import {
  entitled,
  errorResponseSchema,
  newId,
  normalizePhone,
  photoQuerySchema,
  PUBLIC_PHOTO_CACHE,
  onlineCheckoutResultSchema,
  onlineCheckoutSchema,
  publicMenuSchema,
  publicOnlineOrderSchema,
  publicStorefrontSchema,
  quoteRequestSchema,
  quoteSchema,
  SLUG_PATTERN,
  uuidSchema,
  type PosMenu,
  type PublicMenu,
  type PublicStorefront,
  RELAY_OFFLINE_AFTER_MS,
} from '@tably/domain';
import { quoteOnlineOrder, type PickupRules } from '@tably/pos-core';
import { and, asc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { loadSubscription } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { AppError } from '../errors';
import {
  assertPhoneDaily,
  assertPhoneRoom,
  checkoutHash,
  expireDue,
  expiresAtFor,
  guestEmailOf,
  lockLocationCheckout,
  openOrdersForPhone,
  ordersForPhoneSince,
  phoneDaySince,
  publicView,
  snapshotLines,
  statusToken,
  tokenOf,
  TOKEN_PATTERN,
  tokenHash,
  withTaken,
} from '../online/online-orders';
import { type HumanCheck } from '../online/human-check';
import { loadPosMenu } from './menu';
import { publicTableRoutes } from './public-table';

const {
  storefronts,
  storefrontHours,
  locations,
  businesses,
  menuItems,
  menuCategories,
  photos,
  devices,
  onlineOrders,
} = schema;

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

async function publicStorefront(
  tx: Tx,
  t: PublicTenant,
  checkoutRefused = false,
): Promise<PublicStorefront> {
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
    ...(await (async () => {
      const reason = await closedReason(tx, t, checkoutRefused);
      return { orderingOpen: reason === null, closedReason: reason };
    })()),
    weekly: weekly.map((h) => ({
      weekday: h.weekday!,
      opensMinute: h.opensMinute!,
      closesMinute: h.closesMinute!,
    })),
    closedDays: closed.map((c) => c.day!).slice(0, 30),
  };
}

/** The location's POS menu (overrides applied, 86'd and archived items gone) minus items not shown online. */
export async function onlineMenu(tx: Tx, t: PublicTenant): Promise<PosMenu> {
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
        photoId: i.photoId ?? null,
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
 * Why online ordering is closed right now, or null when it is open. Pay at pickup runs on cloud locations only (slice
 * 6): a Relay location's orders must reach its Relay (slice 7), so its storefront takes none yet. The pause switch
 * closes it for a while.
 */
type ClosedReason = null | 'off' | 'offline' | 'paused' | 'unavailable';

async function closedReason(
  tx: Tx,
  t: PublicTenant,
  checkoutRefused: boolean,
  now = new Date(),
): Promise<ClosedReason> {
  const [sf] = await tx
    .select({ on: storefronts.pickupOrders, pausedUntil: storefronts.pausedUntil })
    .from(storefronts)
    .where(eq(storefronts.id, t.storefrontId));
  // HQ's switch (`PUT /locations/:id/storefront/switches`): the storefront is a menu then.
  if (!sf?.on) return 'off';
  // No working human check (production with the fake or without Turnstile's keys): no online checkout at all.
  if (checkoutRefused) return 'unavailable';
  // A Relay location takes orders only while its Relay is in reach (plan §9): the Relay makes the POS order, and an
  // order nobody can see would only expire. Unseen for 2 minutes (or never seen yet): closed.
  const [relay] = await tx
    .select({ id: devices.id, lastSeenAt: devices.lastSeenAt })
    .from(devices)
    .where(
      and(
        eq(devices.locationId, t.locationId),
        eq(devices.kind, 'relay'),
        isNull(devices.revokedAt),
      ),
    )
    .limit(1);
  if (
    relay &&
    (!relay.lastSeenAt || now.getTime() - relay.lastSeenAt.getTime() > RELAY_OFFLINE_AFTER_MS)
  )
    return 'offline';
  if (sf.pausedUntil && sf.pausedUntil > now) return 'paused';
  return null;
}

function assertOpen(reason: ClosedReason) {
  if (reason === 'off')
    throw new AppError(
      409,
      'PICKUP_OFF',
      'This restaurant takes no pickup orders online: call them to order',
    );
  if (reason === 'unavailable')
    throw new AppError(
      503,
      'CHECKOUT_UNAVAILABLE',
      "Online ordering isn't available here right now: call the restaurant to order",
    );
  if (reason === 'offline')
    throw new AppError(
      409,
      'LOCATION_OFFLINE',
      "The restaurant can't receive online orders right now: its system is offline. Try again later, or call them",
    );
  if (reason === 'paused')
    throw new AppError(
      409,
      'ORDERING_PAUSED',
      'The restaurant has paused online orders for a little while: try again soon',
    );
}

/** Pickup rules of a storefront (the slots online orders fill join in `withTaken`). */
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
  };
}

/** Something new from a guest: ask the human check first (it asks Cloudflare, so outside any transaction). */
export async function assertHuman(check: HumanCheck, token: string | undefined, ip: string) {
  const verdict = await check.verify(token, ip);
  if (verdict === 'unavailable')
    throw new AppError(
      503,
      'HUMAN_CHECK_UNAVAILABLE',
      "We couldn't check your order just now: try again in a moment",
    );
  if (verdict === 'failed')
    throw new AppError(
      403,
      'HUMAN_CHECK_FAILED',
      'Please complete the check above the order button, then try again',
    );
}

const cached = (reply: FastifyReply) => reply.header('cache-control', CACHE_PUBLIC);

/**
 * The public API (`/api/v1/public/*`, phase 7 §11): no JWT, its own rate limits and response schemas, the tenant
 * resolved from the address. Every answer carries `nosniff` and a referrer policy; anything not marked cacheable is
 * `no-store`, errors included.
 */
export const publicRoutes: FastifyPluginAsyncZod<{
  db: Db;
  statusKeys: string[];
  /** The checkout's human check, or why online checkout is refused (`createHumanCheck`). */
  human: { check: HumanCheck | null; refusal: string | null };
}> = async (app, { db, statusKeys, human }) => {
  const refused = human.refusal !== null || human.check === null;
  if (human.refusal) app.log.warn(`Online checkout is off: ${human.refusal}`);
  const storefrontOf = (tx: Tx, t: PublicTenant) => publicStorefront(tx, t, refused);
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
      const out = await resolveStorefront(db, req.params.slug, storefrontOf);
      cached(reply);
      return out;
    },
  );

  // The pictures of what is on the online menu, and no other. More of them than of anything else: a page shows dozens.
  app.get(
    '/public/storefronts/:slug/photos/:id',
    {
      config: { rateLimit: { max: 1200, timeWindow: '1 minute' } },
      schema: {
        tags: ['public'],
        summary: 'The photo of an item on the online menu',
        params: slugParam.extend({ id: uuidSchema }),
        querystring: photoQuerySchema,
        response: { 200: z.unknown(), 400: errorResponseSchema, ...errors },
      },
    },
    async (req, reply) => {
      const photo = await resolveStorefront(db, req.params.slug, async (tx, t) => {
        const [p] = await tx
          .select({ type: photos.contentType, full: photos.full, thumb: photos.thumb })
          .from(menuItems)
          .innerJoin(photos, eq(photos.id, menuItems.photoId))
          .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
          .where(
            and(
              eq(menuItems.photoId, req.params.id),
              eq(menuItems.businessId, t.businessId),
              eq(menuItems.isActive, true),
              eq(menuItems.online, true),
              eq(menuCategories.isActive, true),
            ),
          );
        if (!p) throw storefrontNotFound();
        return p;
      });
      return reply
        .type(photo.type)
        .header('cache-control', PUBLIC_PHOTO_CACHE)
        .send(req.query.size === 'full' ? photo.full : (photo.thumb ?? photo.full));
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
          503: errorResponseSchema,
          ...errors,
        },
      },
    },
    async (req) =>
      resolveStorefront(db, req.params.slug, async (tx, t) => {
        assertOpen(await closedReason(tx, t, refused));
        const store = await storefrontOf(tx, t);
        const now = new Date();
        return quoteOnlineOrder({
          menu: await onlineMenu(tx, t),
          lines: req.body.lines,
          pickup: await withTaken(tx, t.locationId, await pickupRules(tx, t, store), now),
          pickupAt: req.body.pickupAt ?? null,
          now,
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

  app.post(
    '/public/storefronts/:slug/orders',
    {
      // Checkout makes an order staff must look at: limited per guest and storefront, much harder than quotes.
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '10 minutes',
          keyGenerator: (req: { ip: string; params: unknown }) =>
            `checkout|${req.ip}|${String((req.params as { slug?: string }).slug ?? '').toLowerCase()}`,
        },
      },
      bodyLimit: 32 * 1024,
      schema: {
        tags: ['public'],
        summary:
          'Check out a basket, pay at pickup: priced again by the server, waits for the restaurant to accept it',
        params: slugParam,
        body: onlineCheckoutSchema,
        response: {
          200: onlineCheckoutResultSchema,
          201: onlineCheckoutResultSchema,
          400: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          503: errorResponseSchema,
          ...errors,
        },
      },
    },
    async (req, reply) => {
      const body = req.body;
      const phone = normalizePhone(body.phone)!;
      const hash = checkoutHash(body, phone);
      // A repeat of a checkout already placed skips the human check (its token was spent); anything new must pass
      // it first, outside the transaction (it asks Cloudflare).
      const repeat = await resolveStorefront(db, req.params.slug, async (tx, t) => {
        const [row] = await tx
          .select({ id: onlineOrders.id })
          .from(onlineOrders)
          .where(
            and(
              eq(onlineOrders.storefrontId, t.storefrontId),
              eq(onlineOrders.idempotencyKey, body.idempotencyKey),
            ),
          );
        return row !== undefined;
      });
      if (!repeat) {
        if (refused) assertOpen('unavailable');
        await assertHuman(human.check!, body.humanToken, req.ip);
      }
      const out = await resolveStorefront(db, req.params.slug, async (tx, t) => {
        await lockLocationCheckout(tx, t.locationId);
        // The same checkout again (a double click, a retry after a lost answer): the same order, never a second.
        const [again] = await tx
          .select()
          .from(onlineOrders)
          .where(
            and(
              eq(onlineOrders.storefrontId, t.storefrontId),
              eq(onlineOrders.idempotencyKey, body.idempotencyKey),
            ),
          );
        if (again) {
          if (again.requestHash !== hash)
            throw new AppError(
              409,
              'IDEMPOTENCY_KEY_REUSED',
              'This checkout was already sent with a different order',
            );
          const token = tokenOf(statusKeys, again.id, again.statusTokenHash);
          if (!token)
            throw new AppError(
              409,
              'CHECKOUT_TOO_OLD',
              'This order was placed a while ago: open the link you were given, or start a new order',
            );
          return { created: false, result: { token, order: await publicView(tx, again) } };
        }
        assertOpen(await closedReason(tx, t, refused));
        const now = new Date();
        await expireDue(tx, now, t.locationId);
        assertPhoneRoom(await openOrdersForPhone(tx, t.locationId, phone));
        assertPhoneDaily(await ordersForPhoneSince(tx, t.locationId, phone, phoneDaySince(now)));
        const store = await storefrontOf(tx, t);
        const menu = await onlineMenu(tx, t);
        const quote = quoteOnlineOrder({
          menu,
          lines: body.lines,
          pickup: await withTaken(tx, t.locationId, await pickupRules(tx, t, store), now),
          pickupAt: body.pickupAt,
          now,
        });
        if (quote.problems.length > 0)
          throw new AppError(
            409,
            'BASKET_CHANGED',
            'Some items in your order changed: check your order again',
            { problems: quote.problems },
          );
        if (quote.pickupMoved || !quote.pickupAt)
          throw new AppError(
            409,
            'SLOT_TAKEN',
            'That pickup time is no longer available: choose another',
          );
        const lines = await snapshotLines(tx, menu, body.lines);
        const id = newId();
        const [row] = await tx
          .insert(onlineOrders)
          .values({
            id,
            orgId: t.orgId,
            businessId: t.businessId,
            locationId: t.locationId,
            storefrontId: t.storefrontId,
            idempotencyKey: body.idempotencyKey,
            requestHash: hash,
            statusTokenHash: tokenHash(statusToken(statusKeys[0]!, id)),
            guestName: body.name.trim(),
            guestPhone: phone,
            guestEmail: guestEmailOf(body),
            note: body.note?.trim() || null,
            pickupAt: new Date(quote.pickupAt),
            lines,
            subtotalMinor: quote.subtotalMinor,
            taxMinor: quote.taxMinor,
            totalMinor: quote.totalMinor,
            currency: store.currency,
            expiresAt: expiresAtFor(now),
          })
          .returning();
        return {
          created: true,
          result: { token: statusToken(statusKeys[0]!, id), order: await publicView(tx, row!) },
        };
      });
      return reply.code(out.created ? 201 : 200).send(out.result);
    },
  );

  app.get(
    '/public/online-orders/:token',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (req: { ip: string }) => `status|${req.ip}`,
        },
      },
      schema: {
        tags: ['public'],
        summary: "A guest's online order, from the status page's secret address",
        params: z.object({ token: z.string().max(64) }),
        response: { 200: publicOnlineOrderSchema, ...errors },
      },
    },
    async (req) => {
      const notFound = () => new AppError(404, 'NOT_FOUND', 'No such order');
      if (!TOKEN_PATTERN.test(req.params.token)) throw notFound();
      const found = await db.execute<{ org_id: string; online_order_id: string }>(
        sql`select org_id, online_order_id from public_online_order_by_token(${tokenHash(req.params.token)})`,
      );
      const hit = found.rows[0];
      if (!hit) throw notFound();
      return withTenant(db, hit.org_id, async (tx) => {
        const now = new Date();
        const [row] = await tx
          .select()
          .from(onlineOrders)
          .where(eq(onlineOrders.id, hit.online_order_id));
        if (!row) throw notFound();
        if (row.status === 'pending' && row.expiresAt <= now) {
          await expireDue(tx, now, row.locationId);
          const [fresh] = await tx.select().from(onlineOrders).where(eq(onlineOrders.id, row.id));
          return publicView(tx, fresh!);
        }
        return publicView(tx, row);
      });
    },
  );

  await app.register(publicTableRoutes, { db, statusKeys, human });
};
