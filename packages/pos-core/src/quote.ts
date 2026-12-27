import {
  computeTax,
  MAX_BASKET_LINES,
  MAX_LINE_QUANTITY,
  MAX_PICKUP_SLOTS,
  MINUTES_PER_DAY,
  PICKUP_DAYS,
  PICKUP_SLOT_MINUTES,
  type CartLine,
  type OpeningPeriod,
  type PickupSlot,
  type PosMenu,
  type Quote,
} from '@tably/domain';
import { badRequest, PosError } from './errors';
import { findMenuItem, priceLine } from './lines';

/** Pickup rules of one storefront. */
export interface PickupRules {
  weekly: readonly OpeningPeriod[];
  /** Local dates (YYYY-MM-DD) with no pickup. */
  closedDays: readonly string[];
  timezone: string;
  leadMinutes: number;
  /** Orders per slot. */
  slotCapacity: number;
  /** Orders already in each slot, by `startsAt`. */
  taken?: ReadonlyMap<string, number>;
}

const MINUTE = 60_000;

/** One formatter per time zone: making them is slow, and a quote turns up to ~100 local times into instants. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Local date (YYYY-MM-DD) and minute of `at` in a time zone. */
export function localTime(at: Date, timeZone: string): { date: string; minute: number } {
  const parts = formatterFor(timeZone).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minute: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** The instant of a local date and minute in a time zone (across DST changes too). */
export function zonedInstant(date: string, minute: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d) + minute * MINUTE;
  // The zone's offset at a guess, then again at the corrected instant (they differ only next to a DST change).
  const offsetAt = (t: number) => {
    const l = localTime(new Date(t), timeZone);
    const [ly, lm, ld] = l.date.split('-').map(Number) as [number, number, number];
    return Date.UTC(ly, lm - 1, ld) + l.minute * MINUTE - Math.floor(t / MINUTE) * MINUTE;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return new Date(t);
}

const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/**
 * The pickup slots a guest may choose: 15-minute starts inside the opening periods of today and the next day (local
 * time), at least the lead time from now, and not full. Oldest first, at most `MAX_PICKUP_SLOTS`. A period belongs to
 * the day it opens and may run past midnight (`closesMinute` up to 2880), so yesterday's late period can still give
 * slots early today; a closed day drops the periods that open on it.
 */
export function pickupSlots(rules: PickupRules, now: Date): PickupSlot[] {
  const earliest = now.getTime() + rules.leadMinutes * MINUTE;
  const today = localTime(now, rules.timezone).date;
  const days = new Set(Array.from({ length: PICKUP_DAYS }, (_, n) => addDays(today, n)));
  const found = new Map<string, PickupSlot>();
  for (let n = -1; n < PICKUP_DAYS; n++) {
    const opensOn = addDays(today, n);
    if (rules.closedDays.includes(opensOn)) continue;
    for (const p of rules.weekly) {
      if (p.weekday !== weekdayOf(opensOn)) continue;
      const first = Math.ceil(p.opensMinute / PICKUP_SLOT_MINUTES) * PICKUP_SLOT_MINUTES;
      for (let m = first; m < p.closesMinute; m += PICKUP_SLOT_MINUTES) {
        const next = m >= MINUTES_PER_DAY;
        const date = next ? addDays(opensOn, 1) : opensOn;
        const minute = next ? m - MINUTES_PER_DAY : m;
        if (!days.has(date)) continue;
        const at = zonedInstant(date, minute, rules.timezone);
        if (at.getTime() < earliest) continue;
        const startsAt = at.toISOString();
        if (found.has(startsAt)) continue;
        if ((rules.taken?.get(startsAt) ?? 0) >= rules.slotCapacity) continue;
        found.set(startsAt, { startsAt, date, minute });
      }
    }
  }
  return [...found.values()]
    .sort((x, y) => (x.startsAt < y.startsAt ? -1 : x.startsAt > y.startsAt ? 1 : 0))
    .slice(0, MAX_PICKUP_SLOTS);
}

/** Whether the restaurant is open at `now`: inside a period of today, or of yesterday running past midnight. */
export function isOpenAt(
  rules: Pick<PickupRules, 'weekly' | 'closedDays' | 'timezone'>,
  now: Date,
): boolean {
  const { date, minute } = localTime(now, rules.timezone);
  return [0, -1].some((n) => {
    const opensOn = addDays(date, n);
    const at = minute - n * MINUTES_PER_DAY;
    return (
      !rules.closedDays.includes(opensOn) &&
      rules.weekly.some(
        (p) => p.weekday === weekdayOf(opensOn) && p.opensMinute <= at && at < p.closesMinute,
      )
    );
  });
}

/**
 * Price a storefront basket from the location's menu (already without items not shown online): each line with
 * `priceLine` and its tax per line (`computeTax`, like the POS), totals as the sum of the lines. A line whose item
 * is gone or whose options no longer fit is not priced but listed in `problems`, so the guest can fix the basket.
 */
export function priceBasket(input: {
  menu: PosMenu;
  lines: readonly CartLine[];
}): Omit<Quote, 'slots' | 'pickupAt' | 'pickupMoved'> {
  if (input.lines.length === 0) throw badRequest('EMPTY_BASKET', 'The basket is empty');
  if (input.lines.length > MAX_BASKET_LINES)
    throw badRequest('BASKET_TOO_BIG', `At most ${MAX_BASKET_LINES} lines in one order`);
  const rates = new Map(input.menu.taxCategories.map((t) => [t.id, t.ratePpm]));
  const lines: Quote['lines'] = [];
  const problems: Quote['problems'] = [];
  input.lines.forEach((line, index) => {
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_LINE_QUANTITY)
      throw badRequest('BASKET_TOO_BIG', `Between 1 and ${MAX_LINE_QUANTITY} of each item`);
    try {
      const item = findMenuItem(input.menu, line.menuItemId);
      const rate = rates.get(item.taxCategoryId);
      if (rate === undefined)
        throw badRequest('ITEM_UNAVAILABLE', 'That item is not on the menu here');
      const { unitPriceMinor, modifiers } = priceLine(item, line.modifierOptionIds);
      const tax = computeTax(unitPriceMinor * line.quantity, rate);
      lines.push({
        index,
        menuItemId: item.id,
        name: item.name,
        quantity: line.quantity,
        unitPriceMinor,
        modifiers: modifiers.map((m) => ({
          optionId: m.optionId,
          name: m.name,
          priceDeltaMinor: m.priceDeltaMinor,
        })),
        note: line.note?.trim() || null,
        netMinor: tax.netMinor,
        taxMinor: tax.taxMinor,
        grossMinor: tax.grossMinor,
      });
    } catch (error) {
      if (!(error instanceof PosError)) throw error;
      problems.push({
        index,
        menuItemId: line.menuItemId,
        code: error.code === 'ITEM_UNAVAILABLE' ? 'ITEM_UNAVAILABLE' : 'MODIFIER_RULE',
        message:
          error.code === 'ITEM_UNAVAILABLE'
            ? 'This item is not available right now'
            : error.message,
      });
    }
  });
  const subtotalMinor = lines.reduce((s, l) => s + l.netMinor, 0);
  const taxMinor = lines.reduce((s, l) => s + l.taxMinor, 0);
  return { lines, problems, subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor };
}

/** A basket priced for pickup (`priceBasket`), with the free slots. The time is the chosen slot if still free, else the earliest. */
export function quoteOnlineOrder(input: {
  menu: PosMenu;
  lines: readonly CartLine[];
  pickup: PickupRules;
  pickupAt?: string | null;
  now: Date;
}): Quote {
  const priced = priceBasket(input);
  const slots = pickupSlots(input.pickup, input.now);
  const wanted = input.pickupAt ? new Date(input.pickupAt).toISOString() : null;
  const chosen = wanted ? slots.find((s) => s.startsAt === wanted) : undefined;
  return {
    ...priced,
    slots,
    pickupAt: chosen?.startsAt ?? slots[0]?.startsAt ?? null,
    pickupMoved: wanted !== null && !chosen,
  };
}
