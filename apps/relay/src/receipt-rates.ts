import { schema } from '@tably/db/sqlite';
import { newId, type KeptRate, type PrintRate } from '@tably/domain';
import type { EventActor } from '@tably/pos-core';
import { eq } from 'drizzle-orm';
import type { Venue } from './auth';
import type { RelayDb } from './db';
import type { Writer } from './store';

/*
 * The second currency on receipts (docs/phase-9-plan.md §8). A bill keeps the rate of its first print: kept here with the
 * print job and its `receipt.rate_kept` event, in one transaction. Nothing about the bill or its money changes.
 */

const { liveReceiptRates } = schema;

/** The rate for a bill's receipt: of its first print, else the last one HQ sent. */
export async function receiptRate(
  db: RelayDb,
  venue: Venue,
  orderId: string,
): Promise<{ rate: PrintRate | null; kept: boolean }> {
  const [row] = await db
    .select()
    .from(liveReceiptRates)
    .where(eq(liveReceiptRates.orderId, orderId));
  return row
    ? { rate: row.data as PrintRate, kept: true }
    : { rate: venue.snapshot.receipt?.second ?? null, kept: false };
}

/** Call right before a receipt is made for printing, in the same `Store.write`. */
export async function keepReceiptRate(
  w: Writer,
  venue: Venue,
  { orderId, totalMinor }: { orderId: string; totalMinor: number },
  by: EventActor,
): Promise<void> {
  const { rate, kept } = await receiptRate(w.db, venue, orderId);
  if (!rate || kept || totalMinor <= 0) return;
  const at = new Date();
  const saved: KeptRate = { id: newId(), orderId, ...rate };
  await saveReceiptRate(w.db, saved, at);
  w.emit({ type: 'receipt.rate_kept', occurredAt: at.toISOString(), by, kept: saved });
}

export const saveReceiptRate = (db: RelayDb, { orderId, ...r }: KeptRate, at: Date) =>
  db
    .insert(liveReceiptRates)
    .values({
      orderId,
      data: { currency: r.currency, rateMilli: r.rateMilli, step: r.step },
      printedAt: at,
    })
    .onConflictDoNothing();
