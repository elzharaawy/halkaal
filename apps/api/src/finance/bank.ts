import { schema } from '@tably/db/pg';
import {
  earnedTips,
  monthDays,
  tradingDay,
  weekStart,
  type CurrencyCode,
  type SalesTaxReport,
  type TipsReport,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { and2, assertBusinessWide } from '../authz';
import type { AccessClaims } from '../auth/claims';
import type { Tx } from '../db';
import { notFound } from '../errors';
import { ledgerSales, salesTaxLines } from '../reports/sales';

/* What the bank, sales tax, tips and month-end routes read (phase 5 slices 7 and 8). */

const {
  accounts,
  businesses,
  devices,
  journalEntries,
  journalLines,
  locations,
  memberships,
  orders,
  payments,
  shifts,
  taxCategories,
  taxPayments,
  tipPayouts,
  users,
} = schema;

/** Records listed on a page (newest first). */
export const LIST = 100;

/** Debits less credits of the lines selected. */
export const DEBIT_NET = sql<string>`coalesce(sum(${journalLines.debitMinor} - ${journalLines.creditMinor}), 0)`;

export async function nameOf(tx: Tx, userId: string) {
  const [u] = await tx.select({ name: users.displayName }).from(users).where(eq(users.id, userId));
  return u?.name ?? 'Someone';
}

/** The business with its locations and each one's trading day now (`today` = the latest of them). */
export async function loadBusiness(tx: Tx, c: AccessClaims, businessId: string) {
  assertBusinessWide(c, businessId);
  return businessNow(tx, businessId);
}

/** The same for a job, which nobody asks for. */
export async function businessNow(tx: Tx, businessId: string) {
  const [biz] = await tx.select().from(businesses).where(eq(businesses.id, businessId));
  if (!biz) throw notFound('Business not found');
  const rows = await tx
    .select()
    .from(locations)
    .where(eq(locations.businessId, businessId))
    .orderBy(asc(locations.name));
  const places = rows.map((l) => ({
    ...l,
    today: tradingDay(new Date(), l.timezone, l.dayRolloverHour),
  }));
  const days = places.map((p) => p.today).sort();
  return {
    biz,
    places,
    today: days[days.length - 1] ?? new Date().toISOString().slice(0, 10),
    currency: biz.currency as CurrencyCode,
  };
}
export type LoadedBusiness = Awaited<ReturnType<typeof loadBusiness>>;

export function placeIn(b: LoadedBusiness, locationId: string) {
  const place = b.places.find((p) => p.id === locationId);
  if (!place) throw notFound('Location not found');
  return place;
}

export async function placeOf(tx: Tx, c: AccessClaims, locationId: string) {
  const [loc] = await tx
    .select({ businessId: locations.businessId })
    .from(locations)
    .where(eq(locations.id, locationId));
  if (!loc) throw notFound('Location not found');
  const business = await loadBusiness(tx, c, loc.businessId);
  return { business, place: placeIn(business, locationId) };
}

/** Everything recorded for one business queues here, so a balance checked is the balance posted against. */
export const lockBank = (tx: Tx, businessId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`bank:${businessId}`}, 0))`);

/**
 * A location's cash in transit, one change at a time: a drawer's close and a bank deposit both look at the balance
 * before they post. Always taken last (after `lockBank` and the drawer's row), so nothing waits for a holder of it.
 */
export const lockCashInTransit = (tx: Tx, locationId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`cash-in-transit:${locationId}`}, 0))`,
  );

/** Debits less credits of one account, at one location or up to a day when given. */
export async function balanceOf(
  tx: Tx,
  businessId: string,
  code: string,
  locationId?: string,
  upTo?: string,
) {
  const [row] = await tx
    .select({ net: DEBIT_NET })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(
      and2(
        eq(journalEntries.businessId, businessId),
        eq(accounts.code, code),
        locationId ? eq(journalEntries.locationId, locationId) : undefined,
        upTo ? sql`${journalEntries.entryDate} <= ${upTo}` : undefined,
      ),
    );
  return Number(row?.net ?? 0);
}

/** What every bank record shows: when, by whom, and whether it was undone. */
export const recorded = (r: {
  id: string;
  entryDate: string;
  reference: string | null;
  byName: string;
  undoneAt: Date | null;
  undoneByName: string | null;
  undoneReason: string | null;
}) => ({
  id: r.id,
  entryDate: r.entryDate,
  reference: r.reference,
  byName: r.byName,
  undone: r.undoneAt
    ? {
        byName: r.undoneByName ?? '',
        reason: r.undoneReason ?? '',
        at: r.undoneAt.toISOString(),
      }
    : null,
});

/** Sales tax of a month per rate and location, checked against 2100, and what is paid and due. */
export async function taxReport(tx: Tx, b: LoadedBusiness, month: string): Promise<SalesTaxReport> {
  const scope = { businessId: b.biz.id, locations: b.places, ...monthDays(month) };
  const lines = await salesTaxLines(tx, scope);
  const books = await ledgerSales(tx, scope);
  const names = await tx
    .select({ name: taxCategories.name, ratePpm: taxCategories.ratePpm })
    .from(taxCategories)
    .where(eq(taxCategories.businessId, b.biz.id))
    .orderBy(asc(taxCategories.name));
  const [paid] = await tx
    .select({ total: sql<string>`coalesce(sum(${taxPayments.amountMinor}), 0)` })
    .from(taxPayments)
    .where(
      and(
        eq(taxPayments.businessId, b.biz.id),
        eq(taxPayments.month, month),
        isNull(taxPayments.undoneAt),
      ),
    );
  const history = await tx
    .select()
    .from(taxPayments)
    .where(eq(taxPayments.businessId, b.biz.id))
    .orderBy(desc(taxPayments.entryDate), desc(taxPayments.createdAt))
    .limit(LIST);
  const sum = (pick: (r: (typeof lines.rows)[number]) => number) =>
    lines.rows.reduce((s, r) => s + pick(r), 0);
  const netTaxMinor = sum((r) => r.collectedMinor - r.refundedMinor);
  const paidMinor = Number(paid?.total ?? 0);
  return {
    businessId: b.biz.id,
    month,
    today: b.today,
    rows: lines.rows
      .map((r) => ({
        ...r,
        name: names.find((n) => n.ratePpm === r.ratePpm)?.name ?? 'Tax',
        locationName: b.places.find((p) => p.id === r.locationId)?.name ?? '',
        netTaxMinor: r.collectedMinor - r.refundedMinor,
      }))
      .sort((x, y) => y.ratePpm - x.ratePpm || x.locationName.localeCompare(y.locationName)),
    taxableMinor: sum((r) => r.taxableMinor),
    collectedMinor: sum((r) => r.collectedMinor),
    refundedMinor: sum((r) => r.refundedMinor),
    netTaxMinor,
    refunds: lines.refunds,
    ...(lines.creditNotes ? { creditNotes: lines.creditNotes } : {}),
    ...(lines.exempt.length
      ? {
          exempt: lines.exempt
            .map((e) => ({
              ...e,
              locationName: b.places.find((p) => p.id === e.locationId)?.name ?? '',
            }))
            .sort((x, y) => x.locationName.localeCompare(y.locationName)),
        }
      : {}),
    paidMinor,
    dueMinor: netTaxMinor - paidMinor,
    matchesLedger: books.taxMinor === netTaxMinor,
    payments: history.map((p) => ({
      ...recorded(p),
      month: p.month,
      amountMinor: p.amountMinor,
    })),
  };
}

/** Tips at one location: what 2200 holds, and per person what they earned, were paid and are owed. */
export async function tipsReport(
  tx: Tx,
  b: LoadedBusiness,
  locationId: string,
): Promise<TipsReport> {
  const place = placeIn(b, locationId);
  // A tip is in the books once its bill is paid.
  const rows = await tx
    .select({
      orderId: payments.orderId,
      kind: payments.kind,
      method: payments.method,
      tipMinor: payments.tipMinor,
      membershipId: payments.takenByMembershipId,
      at: payments.createdAt,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(
      and(
        eq(payments.locationId, place.id),
        eq(orders.status, 'paid'),
        sql`${payments.tipMinor} > 0`,
      ),
    );
  const earned = earnedTips(
    rows.map(({ at, ...r }) => ({
      ...r,
      kind: r.kind as 'payment' | 'refund',
      day: tradingDay(at, place.timezone, place.dayRolloverHour),
    })),
  );
  const paid = await tx
    .select()
    .from(tipPayouts)
    .where(eq(tipPayouts.locationId, place.id))
    .orderBy(desc(tipPayouts.entryDate), desc(tipPayouts.createdAt));
  const standing = paid.filter((p) => !p.undoneAt);
  const ids = [...new Set([...earned, ...standing].map((x) => x.membershipId))];
  const people = ids.length
    ? await tx
        .select({ id: memberships.id, name: users.displayName })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(inArray(memberships.id, ids))
    : [];
  const weekFrom = weekStart(place.today);
  const inWeek = (day: string) => day >= weekFrom && day <= place.today;
  const sum = (xs: readonly { amountMinor: number }[]) => xs.reduce((s, x) => s + x.amountMinor, 0);
  const week = earned.filter((e) => inWeek(e.day));
  const [shift] = await tx
    .select({ countedAt: shifts.countedAt })
    .from(shifts)
    .where(and(eq(shifts.locationId, place.id), eq(shifts.status, 'open')));
  const [relay] = await tx
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(eq(devices.locationId, place.id), eq(devices.kind, 'relay'), isNull(devices.revokedAt)),
    )
    .limit(1);
  // 2200 is a credit balance.
  const held = await balanceOf(tx, b.biz.id, '2200', place.id);
  return {
    businessId: b.biz.id,
    locationId: place.id,
    locationName: place.name,
    weekFrom,
    today: place.today,
    heldMinor: held === 0 ? 0 : -held,
    weekCardMinor: sum(week.filter((e) => e.method === 'card')),
    weekCashMinor: sum(week.filter((e) => e.method === 'cash')),
    weekPaidMinor: sum(standing.filter((p) => inWeek(p.entryDate))),
    drawer: relay ? 'relay' : !shift ? 'closed' : shift.countedAt ? 'counted' : 'open',
    staff: people
      .map((p) => {
        const own = earned.filter((e) => e.membershipId === p.id);
        const got = standing.filter((x) => x.membershipId === p.id);
        return {
          membershipId: p.id,
          name: p.name,
          weekEarnedMinor: sum(own.filter((e) => inWeek(e.day))),
          weekPaidMinor: sum(got.filter((x) => inWeek(x.entryDate))),
          owedMinor: sum(own) - sum(got),
          lastPaidOn: got[0]?.entryDate ?? null,
        };
      })
      .sort((x, y) => y.owedMinor - x.owedMinor || x.name.localeCompare(y.name)),
    payouts: paid.slice(0, LIST).map((p) => ({
      ...recorded(p),
      membershipId: p.membershipId,
      staffName: p.staffName,
      method: p.method as 'cash' | 'bank' | 'payroll',
      amountMinor: p.amountMinor,
    })),
  };
}

/**
 * Tips per person at a location for a pay run (phase 6 slice 7): card and cash tips earned on trading days `from` to
 * `to`, and the card tips still owed there (earned at any time less standing payouts), which caps what payroll pays.
 */
export async function tipsForPayroll(
  tx: Tx,
  place: { id: string; timezone: string; dayRolloverHour: number },
  from: string,
  to: string,
) {
  const rows = await tx
    .select({
      orderId: payments.orderId,
      kind: payments.kind,
      method: payments.method,
      tipMinor: payments.tipMinor,
      membershipId: payments.takenByMembershipId,
      at: payments.createdAt,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(
      and(
        eq(payments.locationId, place.id),
        eq(orders.status, 'paid'),
        sql`${payments.tipMinor} > 0`,
      ),
    );
  const earned = earnedTips(
    rows.map(({ at, ...r }) => ({
      ...r,
      kind: r.kind as 'payment' | 'refund',
      day: tradingDay(at, place.timezone, place.dayRolloverHour),
    })),
  );
  const paid = await tx
    .select({ membershipId: tipPayouts.membershipId, amountMinor: tipPayouts.amountMinor })
    .from(tipPayouts)
    .where(and(eq(tipPayouts.locationId, place.id), isNull(tipPayouts.undoneAt)));
  const out = new Map<string, { cardMinor: number; cashMinor: number; owedMinor: number }>();
  const of = (id: string) => {
    let v = out.get(id);
    if (!v) out.set(id, (v = { cardMinor: 0, cashMinor: 0, owedMinor: 0 }));
    return v;
  };
  for (const e of earned) {
    const v = of(e.membershipId);
    v.owedMinor += e.amountMinor;
    if (e.day < from || e.day > to) continue;
    if (e.method === 'cash') v.cashMinor += e.amountMinor;
    else v.cardMinor += e.amountMinor;
  }
  for (const p of paid) of(p.membershipId).owedMinor -= p.amountMinor;
  return out;
}
