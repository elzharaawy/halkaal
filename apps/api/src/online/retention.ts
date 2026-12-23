import { schema } from '@tably/db/pg';
import { ANONYMOUS_GUEST, ANONYMOUS_GUEST_NOTE, GUEST_DATA_RETENTION_DAYS } from '@tably/domain';
import { and, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '../db';

const { onlineOrders, orders, orderLines } = schema;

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
        note: null,
        lines: row.lines.map((l) => ({ ...l, note: null })),
        requestHash: '',
        anonymisedAt: now,
      })
      .where(eq(onlineOrders.id, row.id));
  }
  const posIds = due.map((r) => r.orderId ?? r.relayOrderId).filter((id): id is string => !!id);
  if (posIds.length) await scrubPosOrders(tx, posIds);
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
  return { anonymised };
}
