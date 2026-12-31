import { schema, type OnlineOrderLineSnapshot } from '@tably/db/pg';
import {
  computeTax,
  MAX_OPEN_ORDERS_PER_PHONE,
  MAX_ORDERS_PER_PHONE_PER_DAY,
  minuteLabel,
  ONLINE_ORDER_ACCEPT_MINUTES,
  phoneLabel,
  tradingDay,
  type CartLine,
  type OnlineCheckout,
  type OnlineOrder,
  type PosMenu,
  type PublicOnlineOrder,
} from '@tably/domain';
import { findMenuItem, priceLine, ticketsToSend, type PickupRules } from '@tably/pos-core';
import { createHmac } from 'node:crypto';
import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { sha256 } from '../auth/crypto';
import { assertNewOrders } from '../cash/control';
import { withTenant, type Db, type Tx } from '../db';
import { AppError } from '../errors';
import { localTime } from '@tably/pos-core';

const {
  onlineOrders,
  orders,
  orderLines,
  orderCounters,
  kitchenTickets,
  menuItems,
  menuCategories,
  storefronts,
  locations,
  businesses,
} = schema;

type OnlineRow = typeof onlineOrders.$inferSelect;

/**
 * The guest's status token: an HMAC of the order id under a key derived from the server's secret (256 bits, base64url,
 * 43 characters). Only its SHA-256 is stored; a retry of the same checkout can give the same token back without
 * keeping it. Without the secret it cannot be worked out from the order id.
 */
export const statusToken = (secret: string, onlineOrderId: string) =>
  createHmac('sha256', `${secret}\u0000tably-online-order-status`)
    .update(onlineOrderId)
    .digest('base64url');
export const tokenHash = (token: string) => sha256(`online-order-status:${token}`);
/**
 * The status link an online order was given, from the keys still configured (newest first): the one whose hash is
 * stored. Null when the key that made it was taken out of `STATUS_LINK_KEYS` (the link itself still works).
 */
export function tokenOf(keys: readonly string[], onlineOrderId: string, storedHash: string) {
  for (const key of keys) {
    const token = statusToken(key, onlineOrderId);
    if (tokenHash(token) === storedHash) return token;
  }
  return null;
}
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The same checkout sent again must be the same request: lines, slot and contact details, as validated. */
export function checkoutHash(body: OnlineCheckout, phone: string): string {
  return sha256(
    JSON.stringify({
      lines: body.lines.map((l) => ({
        menuItemId: l.menuItemId,
        quantity: l.quantity,
        modifierOptionIds: [...(l.modifierOptionIds ?? [])].sort(),
        note: l.note?.trim() || null,
      })),
      pickupAt: new Date(body.pickupAt).toISOString(),
      name: body.name.trim(),
      phone,
      note: body.note?.trim() || null,
      // Only when given, so checkouts without one hash as they did before e-mail existed.
      ...(guestEmailOf(body) ? { email: guestEmailOf(body) } : {}),
    }),
  );
}

/** The address a guest gave, lower case, or null. */
export const guestEmailOf = (body: OnlineCheckout): string | null =>
  body.email?.trim().toLowerCase() || null;

/** One checkout at a time per location, so the per-phone cap and slot capacity cannot be raced past. */
export async function lockLocationCheckout(tx: Tx, locationId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`online:${locationId}`}, 0))`,
  );
}

/** Pending orders past their time become `expired` (at one location, or all of the tenant's). */
export async function expireDue(tx: Tx, now = new Date(), locationId?: string): Promise<number> {
  const done = await tx
    .update(onlineOrders)
    .set({ status: 'expired', decidedAt: now })
    .where(
      and(
        eq(onlineOrders.status, 'pending'),
        lte(onlineOrders.expiresAt, now),
        locationId ? eq(onlineOrders.locationId, locationId) : undefined,
      ),
    )
    .returning({ id: onlineOrders.id });
  return done.length;
}

/** The expiry job: every organisation with an order past its time (`online_order_expiry_targets()`, ids only). */
export async function expireEveryOrg(db: Db, now = new Date()): Promise<{ expired: number }> {
  const targets = await db.execute<{ org_id: string }>(
    sql`select org_id from online_order_expiry_targets(${now.toISOString()}::timestamptz)`,
  );
  let expired = 0;
  for (const { org_id } of targets.rows)
    expired += await withTenant(db, org_id, (tx) => expireDue(tx, now));
  return { expired };
}

/** Online orders already in each pickup slot (waiting or accepted), for the slot capacity. */
export async function takenSlots(
  tx: Tx,
  locationId: string,
  now: Date,
): Promise<Map<string, number>> {
  const rows = await tx
    .select({ at: onlineOrders.pickupAt, n: sql<number>`count(*)::int` })
    .from(onlineOrders)
    .where(
      and(
        eq(onlineOrders.locationId, locationId),
        inArray(onlineOrders.status, ['pending', 'accepted']),
        gte(onlineOrders.pickupAt, now),
      ),
    )
    .groupBy(onlineOrders.pickupAt);
  return new Map(rows.map((r) => [r.at.toISOString(), r.n]));
}

/** Open online orders of one phone number at a location: waiting, or accepted and not yet paid or voided. */
export async function openOrdersForPhone(tx: Tx, locationId: string, phone: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(onlineOrders)
    .leftJoin(orders, eq(orders.id, onlineOrders.orderId))
    .where(
      and(
        eq(onlineOrders.locationId, locationId),
        eq(onlineOrders.guestPhone, phone),
        or(
          eq(onlineOrders.status, 'pending'),
          and(eq(onlineOrders.status, 'accepted'), eq(orders.status, 'open')),
        ),
      ),
    );
  return row?.n ?? 0;
}

export function assertPhoneRoom(open: number) {
  if (open >= MAX_OPEN_ORDERS_PER_PHONE)
    throw new AppError(
      409,
      'TOO_MANY_OPEN_ORDERS',
      'This phone number already has orders waiting here: collect those first, or call the restaurant',
    );
}

/** Online orders a phone number placed at a location since a time, whatever became of them. */
export async function ordersForPhoneSince(tx: Tx, locationId: string, phone: string, since: Date) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(onlineOrders)
    .where(
      and(
        eq(onlineOrders.locationId, locationId),
        eq(onlineOrders.guestPhone, phone),
        gte(onlineOrders.createdAt, since),
      ),
    );
  return row?.n ?? 0;
}

export const phoneDaySince = (now: Date) => new Date(now.getTime() - 24 * 60 * 60 * 1000);

export function assertPhoneDaily(placed: number) {
  if (placed >= MAX_ORDERS_PER_PHONE_PER_DAY)
    throw new AppError(
      429,
      'TOO_MANY_ORDERS_FOR_PHONE',
      'This phone number has placed a lot of orders here today: call the restaurant to order',
    );
}

/**
 * The lines as the server priced them, with what the POS order will need (tax rate, station, revenue account). Built
 * from the same menu and `priceLine` as the quote, so they match it to the cent.
 */
export async function snapshotLines(
  tx: Tx,
  menu: PosMenu,
  lines: readonly CartLine[],
): Promise<OnlineOrderLineSnapshot[]> {
  const rates = new Map(menu.taxCategories.map((t) => [t.id, t.ratePpm]));
  const ids = [...new Set(lines.map((l) => l.menuItemId))];
  const accounts = ids.length
    ? await tx
        .select({ id: menuItems.id, account: menuCategories.revenueAccountId })
        .from(menuItems)
        .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
        .where(inArray(menuItems.id, ids))
    : [];
  const accountOf = new Map(accounts.map((a) => [a.id, a.account]));
  return lines.map((l) => {
    const item = findMenuItem(menu, l.menuItemId);
    const { unitPriceMinor, modifiers } = priceLine(item, l.modifierOptionIds ?? []);
    const rate = rates.get(item.taxCategoryId)!;
    const tax = computeTax(unitPriceMinor * l.quantity, rate);
    return {
      menuItemId: item.id,
      name: item.name,
      quantity: l.quantity,
      unitPriceMinor,
      taxRatePpm: rate,
      revenueAccountId: accountOf.get(item.id) ?? null,
      stationId: item.stationId,
      note: l.note?.trim() || null,
      modifiers,
      netMinor: tax.netMinor,
      taxMinor: tax.taxMinor,
      grossMinor: tax.grossMinor,
    };
  });
}

export const expiresAtFor = (now: Date) =>
  new Date(now.getTime() + ONLINE_ORDER_ACCEPT_MINUTES * 60_000);

const lineView = (l: OnlineOrderLineSnapshot) => ({
  name: l.name,
  quantity: l.quantity,
  modifiers: l.modifiers.map((m) => m.name),
  note: l.note,
  grossMinor: l.grossMinor,
});

/** The POS order of an online order: made in the cloud (`order_id`) or claimed by a Relay (`relay_order_id`). */
export const posOrderIdOf = (r: OnlineRow) => r.orderId ?? r.relayOrderId;

async function posOrdersOf(tx: Tx, rows: OnlineRow[]) {
  const ids = rows.map(posOrderIdOf).filter((id): id is string => id !== null);
  const found = ids.length
    ? await tx
        .select({ id: orders.id, number: orders.orderNumber, status: orders.status })
        .from(orders)
        .where(inArray(orders.id, ids))
    : [];
  return new Map(found.map((o) => [o.id, o]));
}

/** Online orders as staff see them. */
export async function staffViews(tx: Tx, rows: OnlineRow[]): Promise<OnlineOrder[]> {
  const pos = await posOrdersOf(tx, rows);
  return rows.map((r) => {
    const posId = posOrderIdOf(r);
    const o = posId ? pos.get(posId) : undefined;
    return {
      id: r.id,
      status: r.status as OnlineOrder['status'],
      orderId: posId,
      number: o?.number ?? null,
      paid: o?.status === 'paid',
      guestName: r.guestName,
      guestPhone: r.guestPhone,
      note: r.note,
      pickupAt: r.pickupAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decidedByName: r.decidedByName,
      rejectReason: r.rejectReason,
      closedAt: r.closedAt?.toISOString() ?? null,
      closedByName: r.closedByName,
      closedApprovedByName: r.closedApprovedByName,
      closedReason: r.closedReason,
      lines: r.lines.map(lineView),
      subtotalMinor: r.subtotalMinor,
      taxMinor: r.taxMinor,
      totalMinor: r.totalMinor,
    };
  });
}

/** The guest's view, built field by field (and checked by `publicOnlineOrderSchema`). */
export async function publicView(tx: Tx, r: OnlineRow): Promise<PublicOnlineOrder> {
  const pos = await posOrdersOf(tx, [r]);
  const posId = posOrderIdOf(r);
  const o = posId ? pos.get(posId) : undefined;
  const [store] = await tx
    .select({
      slug: storefronts.slug,
      name: storefronts.displayName,
      phone: storefronts.contactPhone,
      locationName: locations.name,
      timezone: locations.timezone,
    })
    .from(storefronts)
    .innerJoin(locations, eq(locations.id, storefronts.locationId))
    .where(eq(storefronts.id, r.storefrontId));
  return {
    status: r.status as PublicOnlineOrder['status'],
    number: o?.number ?? null,
    paid: o?.status === 'paid',
    guestName: r.guestName,
    pickupAt: r.pickupAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    rejectReason: r.rejectReason,
    lines: r.lines.map(lineView),
    subtotalMinor: r.subtotalMinor,
    taxMinor: r.taxMinor,
    totalMinor: r.totalMinor,
    storefront: {
      slug: store!.slug,
      name: store!.name,
      locationName: store!.locationName,
      phone: store!.phone,
      timezone: store!.timezone,
    },
  };
}

/** The next order number of a location's trading day. */
export async function takeOrderNumber(
  tx: Tx,
  at: { orgId: string; locationId: string },
  day: string,
): Promise<number> {
  const [counter] = await tx
    .insert(orderCounters)
    .values({ orgId: at.orgId, locationId: at.locationId, tradingDay: day, lastNumber: 1 })
    .onConflictDoUpdate({
      target: [orderCounters.locationId, orderCounters.tradingDay],
      set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
    })
    .returning({ n: orderCounters.lastNumber });
  return counter!.n;
}

/** Lines a guest ordered online or at the table, put on a POS order as priced then and sent to the kitchen at once. */
export async function sendNewLines(
  tx: Tx,
  to: { orgId: string; locationId: string; orderId: string },
  added: readonly (OnlineOrderLineSnapshot & { alcohol: boolean })[],
  now: Date,
) {
  const lines = await tx
    .insert(orderLines)
    .values(
      added.map((l) => ({
        orgId: to.orgId,
        orderId: to.orderId,
        menuItemId: l.menuItemId,
        name: l.name,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        taxRatePpm: l.taxRatePpm,
        revenueAccountId: l.revenueAccountId,
        alcohol: l.alcohol,
        course: 1,
        note: l.note,
        modifiers: l.modifiers,
        stationId: l.stationId,
      })),
    )
    .returning({ id: orderLines.id, status: orderLines.status, stationId: orderLines.stationId });
  for (const { stationId, lineIds } of ticketsToSend(lines)) {
    const [ticket] = await tx
      .insert(kitchenTickets)
      .values({
        orgId: to.orgId,
        locationId: to.locationId,
        orderId: to.orderId,
        stationId,
        sentAt: now,
      })
      .returning({ id: kitchenTickets.id });
    await tx
      .update(orderLines)
      .set({ status: 'sent', sentAt: now, ticketId: ticket!.id })
      .where(inArray(orderLines.id, lineIds));
  }
}

/**
 * Accepting an online order: a takeaway POS order with the lines as priced at checkout, sent to the kitchen at once
 * (one ticket per station). Payment is taken at the till later, like any order, so the sale posts then.
 */
export async function makePosOrder(
  tx: Tx,
  online: OnlineRow,
  who: { membershipId: string; name: string },
  now = new Date(),
): Promise<string> {
  await assertNewOrders(tx, online.locationId, now);
  const [loc] = await tx
    .select({
      id: locations.id,
      timezone: locations.timezone,
      dayRolloverHour: locations.dayRolloverHour,
      currency: businesses.currency,
    })
    .from(locations)
    .innerJoin(businesses, eq(businesses.id, locations.businessId))
    .where(eq(locations.id, online.locationId));
  const day = tradingDay(now, loc!.timezone, loc!.dayRolloverHour);
  const orderNumber = await takeOrderNumber(tx, online, day);
  const pickup = localTime(online.pickupAt, loc!.timezone);
  const note = [
    `Online pickup ${minuteLabel(pickup.minute)}`,
    `${online.guestName}, ${phoneLabel(online.guestPhone)}`,
    online.note ? `"${online.note}"` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const [order] = await tx
    .insert(orders)
    .values({
      orgId: online.orgId,
      businessId: online.businessId,
      locationId: online.locationId,
      orderNumber,
      tradingDay: day,
      type: 'takeaway',
      tableId: null,
      covers: 1,
      note: note.slice(0, 500),
      currency: loc!.currency,
      openedByMembershipId: who.membershipId,
      openedByName: who.name,
    })
    .returning({ id: orders.id });
  const itemIds = online.lines.map((l) => l.menuItemId).filter((id) => id !== null);
  const alcohol = new Set(
    (itemIds.length
      ? await tx
          .select({ id: menuItems.id })
          .from(menuItems)
          .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
          .where(and(inArray(menuItems.id, itemIds), eq(menuCategories.isAlcohol, true)))
      : []
    ).map((i) => i.id),
  );
  await sendNewLines(
    tx,
    { orgId: online.orgId, locationId: online.locationId, orderId: order!.id },
    online.lines.map((l) => ({
      ...l,
      alcohol: l.menuItemId !== null && alcohol.has(l.menuItemId),
    })),
    now,
  );
  return order!.id;
}

/** Online orders of the last 24 hours and any still waiting, newest first, with the pause switch (staff, Relay). */
export async function onlineList(tx: Tx, locationId: string, now = new Date()) {
  await expireDue(tx, now, locationId);
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const rows = await tx
    .select()
    .from(onlineOrders)
    .where(
      and(
        eq(onlineOrders.locationId, locationId),
        or(eq(onlineOrders.status, 'pending'), gte(onlineOrders.createdAt, since)),
      ),
    )
    .orderBy(desc(onlineOrders.createdAt))
    .limit(200);
  const [sf] = await tx
    .select({ pausedUntil: storefronts.pausedUntil, published: storefronts.published })
    .from(storefronts)
    .where(eq(storefronts.locationId, locationId));
  return {
    orders: await staffViews(tx, rows),
    pausedUntil: sf?.pausedUntil && sf.pausedUntil > now ? sf.pausedUntil.toISOString() : null,
    storefront: !!sf?.published,
  };
}

/** The pause switch: 15 / 30 / 60 minutes, 0 takes orders again. False when the location has no storefront. */
export async function setPause(tx: Tx, locationId: string, minutes: number): Promise<boolean> {
  const [sf] = await tx
    .update(storefronts)
    .set({ pausedUntil: minutes === 0 ? null : new Date(Date.now() + minutes * 60_000) })
    .where(eq(storefronts.locationId, locationId))
    .returning({ id: storefronts.id });
  return !!sf;
}

/** Pickup rules with the slots online orders already fill. */
export async function withTaken(
  tx: Tx,
  locationId: string,
  rules: PickupRules,
  now: Date,
): Promise<PickupRules> {
  return { ...rules, taken: await takenSlots(tx, locationId, now) };
}
