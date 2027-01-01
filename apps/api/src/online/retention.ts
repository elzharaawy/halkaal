import { schema } from '@tably/db/pg';
import {
  ANONYMOUS_GUEST,
  ANONYMOUS_GUEST_NOTE,
  GUEST_DATA_RETENTION_DAYS,
  withoutGuest,
  type Delivery,
} from '@tably/domain';
import { and, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '../db';

const { onlineOrders, orders, orderLines, syncQuarantine } = schema;

/** At most this many online orders are anonymised in one transaction (the job loops until none are left). */
const BATCH = 500;

/** Online orders placed before this time lose their guest's details. */
export const retentionCutoff = (now: Date) =>
  new Date(now.getTime() - GUEST_DATA_RETENTION_DAYS * 86_400_000);

/**
 * Replace the guest's details of an organisation's online orders placed before `before` (plan §12): name 'Guest',
 * phone '', no note, no line notes, request hash dropped, and the POS order's note (it named the guest, phone and
 * note) and its lines' notes. Amounts, lines, payments, stock and journal entries are not touched: sales and the books
 * read the same before and after. Pending orders wait (they expire within minutes). Returns how many were anonymised.
 */
export async function anonymiseGuests(tx: Tx, before: Date, now = new Date()): Promise<number> {
  const due = await tx
    .select({
      id: onlineOrders.id,
      lines: onlineOrders.lines,
      orderId: onlineOrders.orderId,
      relayOrderId: onlineOrders.relayOrderId,
    })
    .from(onlineOrders)
    .where(
      and(
        isNull(onlineOrders.anonymisedAt),
        ne(onlineOrders.status, 'pending'),
        lt(onlineOrders.createdAt, before),
      ),
    )
    .orderBy(onlineOrders.createdAt)
    .limit(BATCH)
    .for('update');
  for (const row of due) {
    await tx
      .update(onlineOrders)
      .set({
        guestName: ANONYMOUS_GUEST,
        guestPhone: '',
        guestEmail: null,
        note: null,
        lines: row.lines.map((l) => ({ ...l, note: null })),
        requestHash: '',
        anonymisedAt: now,
      })
      .where(eq(onlineOrders.id, row.id));
  }
  const posIds = due.map((r) => r.orderId ?? r.relayOrderId).filter((id): id is string => !!id);
  if (posIds.length) {
    await scrubPosOrders(tx, posIds);
    await scrubQuarantine(tx, posIds);
  }
  return due.length;
}

/**
 * Clear the guest's details from POS orders made from online orders: the note and the lines' notes. Also used when a
 * Relay's order event (an overwrite) arrives for an online order already anonymised.
 */
export async function scrubPosOrders(tx: Tx, orderIds: string[]): Promise<void> {
  await tx
    .update(orders)
    .set({ note: ANONYMOUS_GUEST_NOTE })
    .where(
      and(
        inArray(orders.id, orderIds),
        sql`${orders.note} is distinct from ${ANONYMOUS_GUEST_NOTE}`,
      ),
    );
  await tx
    .update(orderLines)
    .set({ note: null })
    .where(and(inArray(orderLines.orderId, orderIds), sql`${orderLines.note} is not null`));
}

/**
 * Clear the guest's details from Relay events of these orders held in `sync_quarantine` (order, payment and refund events
 * carry the whole order): the order's note becomes "Online order" and its lines' notes null. Ids, lines, quantities,
 * prices, payments and versions stay, so each event replays exactly as before. Returns how many rows changed.
 */
export async function scrubQuarantine(tx: Tx, orderIds: string[]): Promise<number> {
  if (orderIds.length === 0) return 0;
  const res = await tx.execute(sql`
    update sync_quarantine q
    set payload = jsonb_set(
      jsonb_set(q.payload, '{order,note}', to_jsonb(${ANONYMOUS_GUEST_NOTE}::text)),
      '{order,lines}',
      (select coalesce(jsonb_agg(jsonb_set(l, '{note}', 'null'::jsonb) order by n), '[]'::jsonb)
         from jsonb_array_elements(q.payload->'order'->'lines') with ordinality x(l, n))
    )
    where q.payload ? 'order'
      and jsonb_typeof(q.payload->'order'->'lines') = 'array'
      and q.payload->'order'->>'id' in (${sql.join(
        orderIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      and (q.payload->'order'->>'note' is distinct from ${ANONYMOUS_GUEST_NOTE}
        or exists (select 1 from jsonb_array_elements(q.payload->'order'->'lines') l
                   where l->>'note' is not null))`);
  return res.rowCount ?? 0;
}

/** A Relay's delivery that arrives after its guest's details were due: they never come in. */
export const withoutOldGuest = <
  T extends {
    type: string;
    openedAt: string;
    note: string | null;
    lines: { note: string | null }[];
    delivery?: Delivery | null | undefined;
  },
>(
  order: T,
  now = new Date(),
): T =>
  order.type === 'delivery' && new Date(order.openedAt) < retentionCutoff(now)
    ? withoutGuest(order)
    : order;

/**
 * Empty the details of deliveries opened before `before`, and their notes, which may name the guest: on the orders and on
 * Relay events set aside (`order`, and `other` of a move). Amounts, lines, payments, stock and journal entries stay.
 */
export async function anonymiseDeliveries(tx: Tx, before: Date): Promise<number> {
  const due = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(isNotNull(orders.delivery), lt(orders.openedAt, before)))
    .orderBy(orders.openedAt)
    .limit(BATCH)
    .for('update');
  if (due.length) {
    const ids = due.map((o) => o.id);
    await tx.update(orders).set({ delivery: null, note: null }).where(inArray(orders.id, ids));
    await tx
      .update(orderLines)
      .set({ note: null })
      .where(and(inArray(orderLines.orderId, ids), isNotNull(orderLines.note)));
  }
  await scrubHeldDeliveries(tx, before);
  return due.length;
}

async function scrubHeldDeliveries(tx: Tx, before: Date): Promise<void> {
  const held = await tx
    .select({ id: syncQuarantine.id, payload: syncQuarantine.payload })
    .from(syncQuarantine)
    .where(
      or(
        sql`jsonb_typeof(${syncQuarantine.payload}->'order'->'delivery') = 'object'`,
        sql`jsonb_typeof(${syncQuarantine.payload}->'other'->'delivery') = 'object'`,
      ),
    );
  type Held = Parameters<typeof withoutGuest>[0] & { openedAt?: unknown };
  const due = (o: unknown): o is Held =>
    !!(o as Held | undefined)?.delivery &&
    Array.isArray((o as Held).lines) &&
    !(new Date(String((o as Held).openedAt)) >= before);
  for (const { id, payload } of held) {
    const { order, other } = payload as { order?: unknown; other?: unknown };
    if (!due(order) && !due(other)) continue;
    await tx
      .update(syncQuarantine)
      .set({
        payload: {
          ...payload,
          ...(due(order) ? { order: withoutGuest(order) } : {}),
          ...(due(other) ? { other: withoutGuest(other) } : {}),
        },
      })
      .where(eq(syncQuarantine.id, id));
  }
}

/** A Relay event just set aside: it keeps no details of a guest whose details are due or already gone. */
export async function scrubHeldEvent(tx: Tx, payload: Record<string, unknown>): Promise<void> {
  if (
    [payload.order, payload.other].some((o) => (o as { delivery?: unknown } | undefined)?.delivery)
  )
    await scrubHeldDeliveries(tx, retentionCutoff(new Date()));
  const order = payload.order as { id?: unknown } | undefined;
  if (typeof order?.id !== 'string') return;
  const [row] = await tx
    .select({ id: onlineOrders.id })
    .from(onlineOrders)
    .where(
      and(
        or(eq(onlineOrders.orderId, order.id), eq(onlineOrders.relayOrderId, order.id)),
        isNotNull(onlineOrders.anonymisedAt),
      ),
    )
    .limit(1);
  if (row) await scrubQuarantine(tx, [order.id]);
}

/** The retention job (BullMQ `online-guest-retention`): every organisation with guest details past 90 days. */
export async function anonymiseEveryOrg(db: Db, now = new Date()): Promise<{ anonymised: number }> {
  const before = retentionCutoff(now);
  const targets = await db.execute<{ org_id: string }>(
    sql`select org_id from online_guest_retention_targets(${before.toISOString()}::timestamptz)`,
  );
  let anonymised = 0;
  for (const { org_id } of targets.rows) {
    for (;;) {
      const n = await withTenant(db, org_id, (tx) => anonymiseGuests(tx, before, now));
      anonymised += n;
      if (n < BATCH) break;
    }
  }
  const deliveries = await db.execute<{ org_id: string }>(
    sql`select org_id from delivery_guest_retention_targets(${before.toISOString()}::timestamptz)`,
  );
  for (const { org_id } of deliveries.rows) {
    for (;;) {
      const n = await withTenant(db, org_id, (tx) => anonymiseDeliveries(tx, before));
      anonymised += n;
      if (n < BATCH) break;
    }
  }
  return { anonymised };
}
