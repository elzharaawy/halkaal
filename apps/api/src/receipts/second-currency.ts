import { schema } from '@tably/db/pg';
import {
  DEFAULT_RATE_STEP,
  isOldRate,
  isRateJump,
  rateText,
  SECOND_CURRENCY,
  SECOND_CURRENCY_RELAY_VERSION,
  type KeptRate,
  type PrintRate,
  type RateChange,
  type SecondCurrency,
} from '@tably/domain';
import { desc, eq, inArray } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { AppError } from '../errors';
import { nameOf } from '../finance/bank';
import { relayAges } from '../relay/older';

/*
 * The second currency on printed bills (docs/phase-9-plan.md §8). `currency_rates` is insert-only and its newest row counts;
 * `receipt_rates` keeps the rate of each bill's first print. Neither touches an order, a payment or the books.
 */

const { businesses, currencyRates, receiptRates } = schema;
type RateRow = typeof currencyRates.$inferSelect;

const latest = async (tx: Tx, businessId: string): Promise<RateRow | null> =>
  (
    await tx
      .select()
      .from(currencyRates)
      .where(eq(currencyRates.businessId, businessId))
      .orderBy(desc(currencyRates.seq))
      .limit(1)
  )[0] ?? null;

const rateOf = (row: Pick<RateRow, 'rateMilli' | 'step'>): PrintRate => ({
  currency: SECOND_CURRENCY,
  rateMilli: row.rateMilli!,
  step: row.step as PrintRate['step'],
});

/** What bills are printed with now; null while it is off. */
export async function currentRate(tx: Tx, businessId: string): Promise<PrintRate | null> {
  const row = await latest(tx, businessId);
  return row?.enabled ? rateOf(row) : null;
}

export async function keptRates(tx: Tx, orderIds: string[]): Promise<KeptRate[]> {
  if (orderIds.length === 0) return [];
  const rows = await tx.select().from(receiptRates).where(inArray(receiptRates.orderId, orderIds));
  return rows.map((r) => ({ id: r.id, orderId: r.orderId, ...rateOf(r) }));
}

/** The rate for a bill's receipt: of its first print, else today's. */
export async function receiptRate(
  tx: Tx,
  order: { id: string; businessId: string },
): Promise<{ rate: PrintRate | null; kept: boolean }> {
  const [kept] = await keptRates(tx, [order.id]);
  return kept
    ? { rate: { currency: kept.currency, rateMilli: kept.rateMilli, step: kept.step }, kept: true }
    : { rate: await currentRate(tx, order.businessId), kept: false };
}

/** Keeps a bill's rate, once: the first print wins. */
export async function keepRate(
  tx: Tx,
  row: Omit<typeof receiptRates.$inferInsert, 'currency'>,
): Promise<void> {
  await tx
    .insert(receiptRates)
    .values({ ...row, currency: SECOND_CURRENCY })
    .onConflictDoNothing();
}

/** Businesses with an old rate, for the count in the sidebar. */
export async function oldRates(tx: Tx, businessIds: string[], now: Date): Promise<number> {
  if (businessIds.length === 0) return 0;
  const rows = await tx
    .selectDistinctOn([currencyRates.businessId], {
      enabled: currencyRates.enabled,
      rateSetAt: currencyRates.rateSetAt,
    })
    .from(currencyRates)
    .where(inArray(currencyRates.businessId, businessIds))
    .orderBy(currencyRates.businessId, desc(currencyRates.seq));
  return rows.filter((r) => r.enabled && isOldRate(r.rateSetAt, now.getTime())).length;
}

/** What one row changed from the one before it. */
function changesOf(row: RateRow, before: RateRow | undefined): RateChange[] {
  const typed = row.rateSetAt !== null && row.rateSetAt.getTime() !== before?.rateSetAt?.getTime();
  const out: RateChange[] = [];
  if (typed) out.push(row.rateMilli === before?.rateMilli ? 'same_rate' : 'rate');
  if (row.enabled !== (before?.enabled ?? false)) out.push(row.enabled ? 'on' : 'off');
  if (row.step !== (before?.step ?? DEFAULT_RATE_STEP)) out.push('rounding');
  return out;
}

const HISTORY = 100;

export async function loadSecondCurrency(
  tx: Tx,
  businessId: string,
  /** The reader's own. */
  venues: { id: string; name: string }[],
): Promise<SecondCurrency> {
  const rows = await tx
    .select()
    .from(currencyRates)
    .where(eq(currencyRates.businessId, businessId))
    .orderBy(desc(currencyRates.seq))
    .limit(HISTORY + 1);
  const now = rows[0];
  const relays = await relayAges(
    tx,
    venues.map((v) => v.id),
    SECOND_CURRENCY_RELAY_VERSION,
  );
  return {
    businessId,
    enabled: now?.enabled ?? false,
    rateMilli: now?.rateMilli ?? null,
    step: (now?.step ?? DEFAULT_RATE_STEP) as SecondCurrency['step'],
    rateSetAt: now?.rateSetAt?.toISOString() ?? null,
    rateSetBy: now?.rateSetBy ?? null,
    old: !!now?.enabled && isOldRate(now.rateSetAt, Date.now()),
    history: rows.slice(0, HISTORY).map((r, i) => ({
      at: r.createdAt.toISOString(),
      byName: r.byName,
      what: changesOf(r, rows[i + 1]),
      rateMilli: r.rateMilli,
      step: r.step,
    })),
    oldRelay: venues.filter((v) => relays.get(v.id)?.older).map((v) => v.name),
  };
}

/** The newest row, held until the end: two people at once each see the other's. */
async function held(tx: Tx, businessId: string): Promise<RateRow | null> {
  await tx
    .select({ id: businesses.id })
    .from(businesses)
    .where(eq(businesses.id, businessId))
    .for('no key update');
  return latest(tx, businessId);
}

async function add(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  last: RateRow | null,
  next: Partial<Pick<RateRow, 'enabled' | 'rateMilli' | 'step' | 'rateSetAt' | 'rateSetBy'>>,
  byName: string,
) {
  await tx.insert(currencyRates).values({
    orgId: c.org,
    businessId,
    seq: (last?.seq ?? 0) + 1,
    currency: SECOND_CURRENCY,
    enabled: last?.enabled ?? false,
    rateMilli: last?.rateMilli ?? null,
    step: last?.step ?? DEFAULT_RATE_STEP,
    rateSetAt: last?.rateSetAt ?? null,
    rateSetBy: last?.rateSetBy ?? null,
    ...next,
    byMembershipId: c.mid,
    byName,
  });
}

/** Types a rate. The same one again says that it is still right today. */
export async function setRate(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: { rateMilli: number; confirmJump: boolean },
): Promise<void> {
  const last = await held(tx, businessId);
  if (!b.confirmJump && isRateJump(last?.rateMilli ?? null, b.rateMilli))
    throw new AppError(
      409,
      'RATE_JUMP',
      `The last rate was ${rateText(last!.rateMilli!)}. Is ${rateText(b.rateMilli)} right?`,
      { lastRateMilli: last!.rateMilli },
    );
  const byName = await nameOf(tx, c.sub);
  await add(
    tx,
    c,
    businessId,
    last,
    { rateMilli: b.rateMilli, rateSetAt: new Date(), rateSetBy: byName },
    byName,
  );
}

/** On or off, and what the amount is rounded to. */
export async function setSecondCurrency(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: { enabled: boolean; step: PrintRate['step'] },
): Promise<void> {
  const last = await held(tx, businessId);
  if (b.enabled && !last?.rateMilli) throw conflict('Type the rate first', 'NO_RATE');
  if (b.enabled === (last?.enabled ?? false) && b.step === (last?.step ?? DEFAULT_RATE_STEP))
    return;
  await add(tx, c, businessId, last, b, await nameOf(tx, c.sub));
}
