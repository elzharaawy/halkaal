import { schema, type TableRequestLineSnapshot } from '@tably/db/pg';
import {
  compareVersions,
  MAX_TABLE_REQUESTS_PER_HOUR,
  RELAY_OFFLINE_AFTER_MS,
  TABLE_ORDERS_RELAY_VERSION,
  TABLE_REQUEST_ANSWER_MINUTES,
  TABLE_REQUEST_SHOWN_HOURS,
  tradingDay,
  type PosMenu,
  type PublicTableRequest,
  type TableClosedReason,
  type TableRequest,
  type TableRequestInput,
  type TableRequestsList,
} from '@tably/domain';
import { isOpenAt } from '@tably/pos-core';
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { sha256 } from '../auth/crypto';
import { conflict } from '../authz';
import { assertNewOrders } from '../cash/control';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';
import { loadOrders } from '../routes/orders';
import { sendNewLines, snapshotLines, takeOrderNumber } from './online-orders';

const {
  businesses,
  devices,
  diningTables,
  locations,
  menuCategories,
  menuItems,
  orders,
  relayStreams,
  storefrontHours,
  storefronts,
  tableCodes,
  tableRequests,
} = schema;

/**
 * Orders from the table by QR (docs/phase-8-plan.md §10). A guest's request changes nothing until a waiter accepts it; then its
 * lines, at the prices the guest saw, go on the table's bill and to the kitchen in one transaction, once.
 */
export type TableRequestRow = typeof tableRequests.$inferSelect;

// ─── codes ───────────────────────────────────────────────────────────────────

const newCode = () => randomBytes(16).toString('base64url');

/** A code for every active table of the venue that has none. */
export async function makeMissingCodes(tx: Tx, loc: { id: string; orgId: string }, name: string) {
  const without = await tx
    .select({ id: diningTables.id })
    .from(diningTables)
    .leftJoin(
      tableCodes,
      and(eq(tableCodes.tableId, diningTables.id), isNull(tableCodes.replacedAt)),
    )
    .where(
      and(
        eq(diningTables.locationId, loc.id),
        eq(diningTables.isActive, true),
        isNull(tableCodes.id),
      ),
    );
  if (without.length === 0) return;
  await tx
    .insert(tableCodes)
    .values(
      without.map((t) => ({
        orgId: loc.orgId,
        locationId: loc.id,
        tableId: t.id,
        code: newCode(),
        madeByName: name,
      })),
    )
    // Two people opened the page at once: the first one's codes stay.
    .onConflictDoNothing();
}

/** The codes in use of the venue's active tables. */
export async function currentCodes(tx: Tx, locationId: string) {
  const rows = await tx
    .select({
      tableId: tableCodes.tableId,
      code: tableCodes.code,
      madeAt: tableCodes.createdAt,
      madeByName: tableCodes.madeByName,
      renewed: sql<boolean>`exists (select 1 from table_codes o where o.table_id = "table_codes"."table_id" and o.replaced_at is not null)`,
    })
    .from(tableCodes)
    .innerJoin(diningTables, eq(diningTables.id, tableCodes.tableId))
    .where(
      and(
        eq(tableCodes.locationId, locationId),
        isNull(tableCodes.replacedAt),
        eq(diningTables.isActive, true),
      ),
    )
    .orderBy(asc(diningTables.name));
  return rows.map((r) => ({ ...r, madeAt: r.madeAt.toISOString() }));
}

/** Replace one table's code, or every code of the venue: the old addresses stop at once. */
export async function renewCodes(
  tx: Tx,
  loc: { id: string; orgId: string },
  name: string,
  tableId?: string,
) {
  if (tableId) {
    const [table] = await tx
      .select({ id: diningTables.id })
      .from(diningTables)
      .where(
        and(
          eq(diningTables.id, tableId),
          eq(diningTables.locationId, loc.id),
          eq(diningTables.isActive, true),
        ),
      );
    if (!table) throw notFound('Table not found');
  }
  await tx
    .update(tableCodes)
    .set({ replacedAt: new Date(), replacedByName: name })
    .where(
      and(
        eq(tableCodes.locationId, loc.id),
        isNull(tableCodes.replacedAt),
        tableId ? eq(tableCodes.tableId, tableId) : undefined,
      ),
    );
  await makeMissingCodes(tx, loc, name);
}

/** The table a code in use belongs to. Unknown, renewed, removed and another storefront's all answer the same. */
export async function tableOfCode(tx: Tx, locationId: string, code: string) {
  const [table] = await tx
    .select({ id: diningTables.id, name: diningTables.name })
    .from(tableCodes)
    .innerJoin(diningTables, eq(diningTables.id, tableCodes.tableId))
    .where(
      and(
        eq(tableCodes.code, code),
        eq(tableCodes.locationId, locationId),
        isNull(tableCodes.replacedAt),
        eq(diningTables.isActive, true),
      ),
    );
  if (!table) throw new AppError(404, 'NOT_FOUND', 'No such table');
  return table;
}

// ─── open or closed ──────────────────────────────────────────────────────────

/** The version of the venue's active Relay when it is too old for table orders ("unknown" before it said), else null. */
export async function oldRelayOf(tx: Tx, locationId: string): Promise<string | null> {
  const relay = await relayOf(tx, locationId);
  if (!relay) return null;
  return relay.version && compareVersions(relay.version, TABLE_ORDERS_RELAY_VERSION) >= 0
    ? null
    : (relay.version ?? 'unknown');
}

async function relayOf(tx: Tx, locationId: string) {
  const [relay] = await tx
    .select({ lastSeenAt: devices.lastSeenAt, version: relayStreams.softwareVersion })
    .from(devices)
    .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
    .where(
      and(eq(devices.locationId, locationId), eq(devices.kind, 'relay'), isNull(devices.revokedAt)),
    )
    .limit(1);
  return relay;
}

/** Why the venue's tables take no orders now, or null when they do. The menu shows either way. */
export async function tableClosedReason(
  tx: Tx,
  storefrontId: string,
  /** No working human check: nothing a guest sends can be trusted. */
  humanRefused: boolean,
  now = new Date(),
): Promise<TableClosedReason | null> {
  const [sf] = await tx
    .select({
      locationId: storefronts.locationId,
      on: storefronts.tableOrders,
      pausedUntil: storefronts.tablePausedUntil,
      timezone: locations.timezone,
    })
    .from(storefronts)
    .innerJoin(locations, eq(locations.id, storefronts.locationId))
    .where(eq(storefronts.id, storefrontId));
  if (!sf?.on) return 'off';
  if (humanRefused || (await oldRelayOf(tx, sf.locationId))) return 'unavailable';
  const relay = await relayOf(tx, sf.locationId);
  if (
    relay &&
    (!relay.lastSeenAt || now.getTime() - relay.lastSeenAt.getTime() > RELAY_OFFLINE_AFTER_MS)
  )
    return 'offline';
  if (sf.pausedUntil && sf.pausedUntil > now) return 'paused';
  const hours = await tx
    .select()
    .from(storefrontHours)
    .where(eq(storefrontHours.storefrontId, storefrontId));
  const open = isOpenAt(
    {
      timezone: sf.timezone,
      closedDays: hours.flatMap((h) => (h.closedOn ? [h.closedOn] : [])),
      weekly: hours.flatMap((h) =>
        h.closedOn
          ? []
          : [{ weekday: h.weekday!, opensMinute: h.opensMinute!, closesMinute: h.closesMinute! }],
      ),
    },
    now,
  );
  return open ? null : 'closed';
}

const CLOSED: Record<TableClosedReason, [number, string, string]> = {
  off: [409, 'TABLE_ORDERS_OFF', 'You cannot order from the table here: ask your waiter'],
  unavailable: [
    503,
    'TABLE_ORDERS_UNAVAILABLE',
    'Ordering from the table does not work right now: ask your waiter',
  ],
  offline: [
    409,
    'LOCATION_OFFLINE',
    'Ordering from the table does not work right now: ask your waiter',
  ],
  paused: [
    409,
    'ORDERING_PAUSED',
    'Orders from the table are paused for a little while: ask your waiter',
  ],
  closed: [409, 'RESTAURANT_CLOSED', 'The restaurant is closed right now'],
};
export function assertTableOpen(reason: TableClosedReason | null) {
  if (reason) throw new AppError(...CLOSED[reason]);
}

// ─── the guest's request ─────────────────────────────────────────────────────

/** The same request sent again must be for the same table and items. */
export const tableRequestHash = (body: TableRequestInput) =>
  sha256(
    JSON.stringify({
      table: sha256(`table-code:${body.code}`),
      lines: body.lines.map((l) => ({
        menuItemId: l.menuItemId,
        quantity: l.quantity,
        modifierOptionIds: [...(l.modifierOptionIds ?? [])].sort(),
        note: l.note?.trim() || null,
      })),
    }),
  );

/** Requests nobody answered in time become `expired`: done on every read, no job needed. */
export async function expireTableRequests(tx: Tx, locationId: string, now = new Date()) {
  await tx
    .update(tableRequests)
    .set({ status: 'expired', decidedAt: sql`${tableRequests.expiresAt}` })
    .where(
      and(
        eq(tableRequests.locationId, locationId),
        eq(tableRequests.status, 'pending'),
        lte(tableRequests.expiresAt, now),
      ),
    );
}

export async function lockTable(tx: Tx, tableId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`table-request:${tableId}`}, 0))`,
  );
}

/** One waiting at a time, and so many an hour whatever became of them. The caller holds `lockTable`. */
export async function assertTableRoom(tx: Tx, tableId: string, now: Date) {
  const [row] = await tx
    .select({
      waiting: sql<number>`count(*) filter (where ${tableRequests.status} = 'pending')::int`,
      hour: sql<number>`count(*) filter (where ${tableRequests.createdAt} > ${new Date(now.getTime() - 3_600_000).toISOString()}::timestamptz)::int`,
    })
    .from(tableRequests)
    .where(eq(tableRequests.tableId, tableId));
  if (row!.waiting > 0)
    throw conflict(
      'An order from this table is waiting for the waiter already: send this one after that',
      'TABLE_WAITING',
    );
  if (row!.hour >= MAX_TABLE_REQUESTS_PER_HOUR)
    throw new AppError(
      429,
      'TOO_MANY_TABLE_REQUESTS',
      'This table has sent a lot of orders: ask your waiter for more',
    );
}

/** The lines as priced for the guest, with what the bill will need. */
export async function tableLinesOf(
  tx: Tx,
  menu: PosMenu,
  lines: TableRequestInput['lines'],
): Promise<TableRequestLineSnapshot[]> {
  const alcohol = await alcoholItems(
    tx,
    lines.map((l) => l.menuItemId),
  );
  return (await snapshotLines(tx, menu, lines)).map((l) => ({
    ...l,
    alcohol: l.menuItemId !== null && alcohol.has(l.menuItemId),
  }));
}

async function alcoholItems(tx: Tx, ids: string[]) {
  const rows = await tx
    .select({ id: menuItems.id })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(and(inArray(menuItems.id, ids), eq(menuCategories.isAlcohol, true)));
  return new Set(rows.map((r) => r.id));
}

export const answerBy = (now: Date) =>
  new Date(now.getTime() + TABLE_REQUEST_ANSWER_MINUTES * 60_000);

const guestLine = (l: TableRequestLineSnapshot) => ({
  name: l.name,
  quantity: l.quantity,
  modifiers: l.modifiers.map((m) => m.name),
  note: l.note,
  grossMinor: l.grossMinor,
});

/** What the phone that sent it sees, built field by field. */
export const publicTableRequest = (r: TableRequestRow): PublicTableRequest => ({
  status: r.status as PublicTableRequest['status'],
  table: r.tableName,
  sentAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(),
  rejectReason: r.rejectReason,
  lines: r.lines.map(guestLine),
  subtotalMinor: r.subtotalMinor,
  taxMinor: r.taxMinor,
  totalMinor: r.totalMinor,
});

/** A phone's requests at this storefront, by their tokens' hashes, in that order. */
export async function requestsOfPhone(
  tx: Tx,
  t: { storefrontId: string; locationId: string },
  hashes: string[],
  now = new Date(),
) {
  await expireTableRequests(tx, t.locationId, now);
  const rows = await tx
    .select()
    .from(tableRequests)
    .where(
      and(
        eq(tableRequests.storefrontId, t.storefrontId),
        inArray(tableRequests.statusTokenHash, hashes),
        gte(
          tableRequests.createdAt,
          new Date(now.getTime() - TABLE_REQUEST_SHOWN_HOURS * 3_600_000),
        ),
      ),
    );
  const byHash = new Map(rows.map((r) => [r.statusTokenHash, r]));
  return hashes.map((h) => {
    const row = byHash.get(h);
    return row ? publicTableRequest(row) : null;
  });
}

// ─── the waiter ──────────────────────────────────────────────────────────────

/** Requests as staff see them; a waiting one with the table's open bill. */
export async function staffTableRequests(tx: Tx, rows: TableRequestRow[]): Promise<TableRequest[]> {
  const waiting = rows.filter((r) => r.status === 'pending').map((r) => r.tableId);
  const billIds = rows.flatMap((r) => (r.orderId ? [r.orderId] : []));
  const open = waiting.length
    ? await loadOrders(
        tx,
        await tx
          .select()
          .from(orders)
          .where(and(eq(orders.status, 'open'), inArray(orders.tableId, waiting))),
      )
    : [];
  const numbers = new Map(
    (billIds.length
      ? await tx
          .select({ id: orders.id, number: orders.orderNumber })
          .from(orders)
          .where(inArray(orders.id, billIds))
      : []
    ).map((o) => [o.id, o.number]),
  );
  const byTable = new Map(open.map((o) => [o.tableId, o]));
  return rows.map((r) => {
    const bill = r.status === 'pending' ? byTable.get(r.tableId) : undefined;
    return {
      id: r.id,
      tableId: r.tableId,
      tableName: r.tableName,
      status: r.status as TableRequest['status'],
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decidedByName: r.decidedByName,
      rejectReason: r.rejectReason,
      lines: r.lines.map((l) => ({ ...guestLine(l), netMinor: l.netMinor, alcohol: l.alcohol })),
      subtotalMinor: r.subtotalMinor,
      taxMinor: r.taxMinor,
      totalMinor: r.totalMinor,
      bill: bill ? { number: bill.orderNumber, totalMinor: bill.totalMinor } : null,
      orderId: r.orderId,
      orderNumber: r.orderId ? (numbers.get(r.orderId) ?? null) : null,
    };
  });
}

/** The last 24 hours' requests and any still waiting, newest first, with the pause (staff, Relay). */
export async function tableRequestList(
  tx: Tx,
  locationId: string,
  now = new Date(),
): Promise<TableRequestsList> {
  await expireTableRequests(tx, locationId, now);
  const rows = await tx
    .select()
    .from(tableRequests)
    .where(
      and(
        eq(tableRequests.locationId, locationId),
        or(
          eq(tableRequests.status, 'pending'),
          gte(tableRequests.createdAt, new Date(now.getTime() - 24 * 3_600_000)),
        ),
      ),
    )
    .orderBy(desc(tableRequests.createdAt), desc(tableRequests.id))
    .limit(200);
  const [sf] = await tx
    .select({
      on: storefronts.tableOrders,
      published: storefronts.published,
      pausedUntil: storefronts.tablePausedUntil,
    })
    .from(storefronts)
    .where(eq(storefronts.locationId, locationId));
  return {
    requests: await staffTableRequests(tx, rows),
    on: !!sf?.on && sf.published,
    pausedUntil: sf?.pausedUntil && sf.pausedUntil > now ? sf.pausedUntil.toISOString() : null,
  };
}

/** Pause for 15 / 30 / 60 minutes, 0 takes orders again. False without a storefront. */
export async function pauseTableOrders(tx: Tx, locationId: string, minutes: number) {
  const [sf] = await tx
    .update(storefronts)
    .set({ tablePausedUntil: minutes === 0 ? null : new Date(Date.now() + minutes * 60_000) })
    .where(eq(storefronts.locationId, locationId))
    .returning({ id: storefronts.id });
  return !!sf;
}

/** Waiting and in time, or why it cannot be answered. The row is locked by the caller. */
export function assertAnswerable(row: TableRequestRow, now: Date) {
  if (row.status === 'expired' || (row.status === 'pending' && row.expiresAt <= now))
    throw conflict(
      'Nobody answered this order in time: the guests were told to ask a waiter',
      'TABLE_REQUEST_EXPIRED',
    );
  if (row.status !== 'pending')
    throw conflict(
      `This order was ${row.status} already${row.decidedByName ? ` by ${row.decidedByName}` : ''}`,
      'TABLE_REQUEST_DECIDED',
    );
}

/**
 * Put an accepted request on the table's bill: the one open there, or a new one. Locks the table, then its bill, so opening,
 * moving, paying and removing cannot cross it. The lines keep the prices the guest saw, are sent to the kitchen at once
 * (what a waiter typed and has not sent is left alone), and a bill asked for is no longer asked for. Answers the bill's id.
 */
export async function putOnBill(
  tx: Tx,
  row: TableRequestRow,
  who: { membershipId: string; name: string },
  covers: number,
  now: Date,
): Promise<string> {
  const [table] = await tx
    .select()
    .from(diningTables)
    .where(eq(diningTables.id, row.tableId))
    // Not `update`: a payment that changes its bill twice re-checks the table's key, and would wait here for ever.
    .for('no key update');
  if (!table?.isActive)
    throw conflict('This table was removed: open an order at another one', 'TABLE_REMOVED');
  const [open] = await tx
    .select({ id: orders.id, version: orders.version })
    .from(orders)
    .where(and(eq(orders.tableId, row.tableId), eq(orders.status, 'open')))
    .for('update');
  let orderId = open?.id;
  if (!orderId) {
    await assertNewOrders(tx, row.locationId, now);
    const [loc] = await tx
      .select({
        timezone: locations.timezone,
        dayRolloverHour: locations.dayRolloverHour,
        currency: businesses.currency,
      })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, row.locationId));
    const day = tradingDay(now, loc!.timezone, loc!.dayRolloverHour);
    const [made] = await tx
      .insert(orders)
      .values({
        orgId: row.orgId,
        businessId: row.businessId,
        locationId: row.locationId,
        orderNumber: await takeOrderNumber(tx, row, day),
        tradingDay: day,
        type: 'dine_in',
        tableId: table.id,
        tableArea: table.area,
        covers,
        currency: loc!.currency,
        openedByMembershipId: who.membershipId,
        openedByName: who.name,
      })
      .returning({ id: orders.id });
    orderId = made!.id;
  }
  await sendNewLines(tx, { ...row, orderId }, row.lines, now);
  if (open)
    await tx
      .update(orders)
      .set({ version: open.version + 1, billRequestedAt: null })
      .where(eq(orders.id, open.id));
  return orderId;
}

/** A Relay's bill with the items of a request it claimed has arrived: the request names it now, once. */
export async function linkRelayBill(
  tx: Tx,
  locationId: string,
  requestId: string,
  orderId: string,
) {
  await tx
    .update(tableRequests)
    .set({ orderId })
    .where(
      and(
        eq(tableRequests.id, requestId),
        eq(tableRequests.locationId, locationId),
        eq(tableRequests.status, 'accepted'),
        isNotNull(tableRequests.relayClaimId),
        isNull(tableRequests.orderId),
      ),
    );
}
