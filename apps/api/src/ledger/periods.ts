import { schema } from '@tably/db/pg';
import { addDays, monthDays } from '@tably/domain';
import type { JournalEntryDraft } from '@tably/ledger';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { conflict } from '../authz';
import type { Tx } from '../db';

const { accountingPeriods } = schema;

/**
 * Locked periods (phase 5 slice 8, plan §8). A locked month stops everything on or before its last day.
 *
 * What the POS, the Relay and the stock they move post is dated by when it happened, and may only reach the cloud days
 * later: in a locked month it posts on the first open day instead and says which day it belongs to (`late_of`). Anything
 * a person dated is refused, so they can choose another day. An expense can be either: one paid from the drawer on a
 * terminal is posted with `late: true`, one dated in HQ is not.
 */
const POSTS_LATE = new Set([
  'order',
  'refund',
  'cash_movement',
  'shift_close',
  'shift_takings',
  'stock_sale',
  'stock_shortfall',
  // a month of the fixed assets: posted by a job, so nobody can choose another day
  'depreciation',
]);

const lockKey = (businessId: string) => sql`hashtextextended(${`books:${businessId}`}, 0)`;

/** Posting holds this until it commits, so a month cannot be locked under an entry on its way in. */
export const holdBooksOpen = (tx: Tx, businessId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock_shared(${lockKey(businessId)})`);

/** Locking and unlocking wait for every posting under way (up to `lock_timeout`), and hold new ones back. */
export const holdBooksClosed = (tx: Tx, businessId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(${lockKey(businessId)})`);

/** The lock that stands last, or null when every period is open. */
export async function newestLock(tx: Tx, businessId: string) {
  const [row] = await tx
    .select()
    .from(accountingPeriods)
    .where(and(eq(accountingPeriods.businessId, businessId), isNull(accountingPeriods.unlockedAt)))
    .orderBy(desc(accountingPeriods.month))
    .limit(1);
  return row ?? null;
}

/** The last locked day of a business, or null. */
export async function lockedThrough(tx: Tx, businessId: string): Promise<string | null> {
  const row = await newestLock(tx, businessId);
  return row ? monthDays(row.month).to : null;
}

/** The draft on the day it may post, and the day it belongs to when that is another one. */
export async function openDayFor(
  tx: Tx,
  draft: JournalEntryDraft,
  late = false,
): Promise<{ draft: JournalEntryDraft; lateOf: string | null }> {
  await holdBooksOpen(tx, draft.businessId);
  const through = await lockedThrough(tx, draft.businessId);
  if (!through || draft.entryDate > through) return { draft, lateOf: null };
  if (!(late || POSTS_LATE.has(draft.sourceType ?? '')) || draft.reversesEntryId)
    throw conflict(
      `The books are locked up to ${through}. Choose a later day, or unlock the month first.`,
      'PERIOD_LOCKED',
    );
  return {
    draft: {
      ...draft,
      entryDate: addDays(through, 1),
      description: `${draft.description} (late, for ${draft.entryDate})`,
    },
    lateOf: draft.entryDate,
  };
}
