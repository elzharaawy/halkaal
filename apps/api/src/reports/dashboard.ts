import { schema } from '@tably/db/pg';
import {
  addDays,
  comparisonShift,
  DASHBOARD_TREND_DAYS,
  dashboardDays,
  daysBetween,
  RELAY_OFFLINE_AFTER_MS,
  tillNetOf,
  tradingDay,
  type Dashboard,
  type DashboardRange,
  type SalesSummary,
} from '@tably/domain';
import { localTime, mergeItems, mergeSummaries, zonedInstant } from '@tably/pos-core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../db';
import { loadRollups, loadSalesSummary, salesSummaryUpTo, type SalesScope } from './sales';

const { devices, journalEntries, menuItems, relayStreams } = schema;

export interface DashboardLocation {
  id: string;
  name: string;
  timezone: string;
  dayRolloverHour: number;
}

/** The locations whose Relay has been silent for 2 minutes, with its last sync. */
export async function silentRelays(tx: Tx, locationIds: readonly string[], now: Date) {
  if (locationIds.length === 0) return new Map<string, Date | null>();
  const rows = await tx
    .select({
      locationId: devices.locationId,
      seenAt: devices.lastSeenAt,
      syncedAt: relayStreams.lastBatchAt,
    })
    .from(devices)
    .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
    .where(
      and(
        inArray(devices.locationId, [...locationIds]),
        eq(devices.kind, 'relay'),
        isNull(devices.revokedAt),
      ),
    );
  return new Map(
    rows
      .filter((r) => !r.seenAt || now.getTime() - r.seenAt.getTime() > RELAY_OFFLINE_AFTER_MS)
      .map((r) => [r.locationId, r.syncedAt]),
  );
}

const groupBy = <T>(rows: readonly T[], key: (r: T) => string) => {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return [...out.values()];
};

export const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Each location's own days, and the moment weeks earlier its comparison stops at. */
export function planOf(
  loc: DashboardLocation,
  range: DashboardRange,
  now: Date,
  /** When its figures were last complete: now, or a silent Relay's last sync. */
  asOf: Date,
  custom?: { from: string; to: string },
) {
  const today = tradingDay(now, loc.timezone, loc.dayRolloverHour);
  const { from, to } = dashboardDays(range, today, custom);
  const shift = comparisonShift(from, to);
  // The same time on the clock that day, not the same number of hours ago (clocks change in between).
  const local = localTime(asOf, loc.timezone);
  const cut = new Date(
    zonedInstant(addDays(local.date, -shift), local.minute, loc.timezone).getTime() +
      (asOf.getTime() % 60_000),
  );
  return {
    loc,
    today,
    from,
    to,
    prevFrom: addDays(from, -shift),
    prevTo: addDays(to, -shift),
    cut,
    cutDay: addDays(tradingDay(asOf, loc.timezone, loc.dayRolloverHour), -shift),
    upTo: clock(local.minute),
  };
}
type Plan = ReturnType<typeof planOf>;

/** The comparison of locations sharing one cut: whole days before it, and that day up to it. */
async function previousOf(tx: Tx, businessId: string, plans: readonly Plan[]) {
  const p = plans[0]!;
  const scope: SalesScope = {
    businessId,
    locations: plans.map((x) => x.loc),
    from: p.prevFrom,
    to: p.prevTo,
  };
  const partial = p.cutDay <= p.prevTo;
  if (!partial) return { partial, summary: await loadSalesSummary(tx, scope), full: null };
  const parts: SalesSummary[] = [];
  let full: SalesSummary | null = null;
  const before = addDays(p.cutDay, -1);
  if (p.prevFrom <= before) parts.push(await loadSalesSummary(tx, { ...scope, to: before }));
  if (p.prevFrom <= p.cutDay) {
    const day = await salesSummaryUpTo(tx, { ...scope, from: p.cutDay, to: p.cutDay }, p.cut);
    parts.push(day.upTo);
    full = day.full;
  }
  return { partial, summary: mergeSummaries(parts, daysBetween(p.prevFrom, p.prevTo)), full };
}

const figuresOf = (s: SalesSummary) => ({
  netMinor: s.netMinor,
  orders: s.totals.orders,
  covers: s.totals.covers,
  averageOrderMinor: s.averageOrderMinor,
  byHour: hoursOf(s),
});
const hoursOf = (s: SalesSummary) => s.byHour.map(({ hour, netMinor }) => ({ hour, netMinor }));

const TOP_ITEMS = 5;

/**
 * Sales for the dashboard. The current figures are `loadSalesSummary`'s, the sales report's own; each location uses its
 * own trading day and clock.
 */
export async function dashboardSales(
  tx: Tx,
  input: {
    businessId: string;
    locations: readonly DashboardLocation[];
    range: DashboardRange;
    custom?: { from: string; to: string } | undefined;
    now: Date;
    silent: ReadonlyMap<string, Date | null>;
  },
): Promise<NonNullable<Dashboard['sales']>> {
  const { businessId, locations, range, custom, now, silent } = input;
  const plans = locations.map((l) => planOf(l, range, now, silent.get(l.id) ?? now, custom));

  const current: SalesSummary[] = [];
  const items = [];
  const byDay = new Map<
    string,
    { netMinor: number; tillMinor: number; covers: number; orders: number }
  >();
  for (const same of groupBy(plans, (p) => `${p.today}|${p.from}|${p.to}`)) {
    const p = same[0]!;
    const scope = { businessId, locations: same.map((x) => x.loc) };
    current.push(await loadSalesSummary(tx, { ...scope, from: p.from, to: p.to }));
    const rollups = await loadRollups(tx, { ...scope, from: p.from, to: p.to });
    items.push(...rollups.map((r) => r.data.items));
    const trendFrom = addDays(p.today, -DASHBOARD_TREND_DAYS);
    const trendTo = addDays(p.today, -1);
    for (const day of daysBetween(trendFrom, trendTo))
      if (!byDay.has(day)) byDay.set(day, { netMinor: 0, tillMinor: 0, covers: 0, orders: 0 });
    for (const r of await loadRollups(tx, { ...scope, from: trendFrom, to: trendTo })) {
      const d = byDay.get(r.day)!;
      d.netMinor += r.data.summary.netMinor;
      d.tillMinor += tillNetOf(r.data.summary);
      d.covers += r.data.summary.totals.covers;
      d.orders += r.data.summary.totals.orders;
    }
  }

  const earlier = [];
  for (const same of groupBy(
    plans,
    (p) => `${p.prevFrom}|${p.prevTo}|${p.cutDay}|${p.cut.getTime()}`,
  ))
    earlier.push(await previousOf(tx, businessId, same));
  const partial = earlier.some((e) => e.partial);
  const first = plans[0]!;
  const upTo = plans.every((p) => p.upTo === first.upTo) ? first.upTo : null;
  const days = daysBetween(first.from, first.to);
  const previous = mergeSummaries(
    earlier.map((e) => e.summary),
    daysBetween(first.prevFrom, first.prevTo),
  );
  const oneDay = partial && days.length === 1;

  // Today's names, as in the report by item.
  const top = mergeItems(items)
    .filter((i) => i.units > 0 && i.netMinor > 0)
    .slice(0, TOP_ITEMS);
  const ids = top.flatMap((i) => (i.menuItemId ? [i.menuItemId] : []));
  const names = ids.length
    ? await tx
        .select({ id: menuItems.id, name: menuItems.name })
        .from(menuItems)
        .where(inArray(menuItems.id, ids))
    : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));

  return {
    everSold: await hasSold(
      tx,
      locations.map((l) => l.id),
    ),
    current: figuresOf(mergeSummaries(current, days)),
    previous: {
      from: first.prevFrom,
      to: first.prevTo,
      ...figuresOf(previous),
      partial,
      upTo: partial ? upTo : null,
      fullByHour: oneDay
        ? hoursOf(
            mergeSummaries(
              earlier.map((e) => e.full ?? e.summary),
              [],
            ),
          )
        : null,
    },
    trend: [...byDay]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, d]) => ({
        day,
        netMinor: d.netMinor,
        covers: d.covers,
        averageOrderMinor: d.orders ? Math.round(d.tillMinor / d.orders) : 0,
      })),
    topItems: top.map((i) => ({
      name: (i.menuItemId && nameOf.get(i.menuItemId)) || i.name,
      categoryName: i.categoryName,
      units: i.units,
      netMinor: i.netMinor,
    })),
  };
}

export async function hasSold(tx: Tx, locationIds: readonly string[]): Promise<boolean> {
  if (locationIds.length === 0) return false;
  const rows = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        inArray(journalEntries.locationId, [...locationIds]),
        eq(journalEntries.sourceType, 'order'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
