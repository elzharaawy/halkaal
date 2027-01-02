import {
  daysBetween,
  minuteLabel,
  SETUP_STEPS,
  type Dashboard,
  type HqPageKey,
  type SetupStepKey,
} from '@tably/domain';
import { daysLabel } from './sales-report';

export const DASHBOARD_RANGE_LABELS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'custom', label: 'Custom' },
] as const;

const dateText = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
export const weekday = (iso: string) => dateText(iso, { weekday: 'long' });
/** "Thursday, December 24". */
export const longDay = (iso: string) =>
  dateText(iso, { weekday: 'long', month: 'long', day: 'numeric' });

/** "Thu, Dec 24". */
export const shortDay = (iso: string) =>
  dateText(iso, { weekday: 'short', month: 'short', day: 'numeric' });

/** The dashboard of one day: today's own page, or the custom range from that day to itself. */
export const dayHref = (day: string, today: string): string =>
  day === today ? '/' : `/?range=custom&from=${day}&to=${day}`;

type Days = Pick<Dashboard, 'range' | 'from' | 'to'>;

/** What the figures are compared with: "last Thursday", "the week before", "Nov 3 to Nov 26". */
export function comparedWith(d: Days, previous: { from: string; to: string }): string {
  if (d.range === 'today') return `last ${weekday(previous.from)}`;
  if (d.range === 'week') return 'the week before';
  return daysLabel(previous.from, previous.to);
}

/** The line that says how: whole days, or up to the time of day the figures reach. */
export function comparisonNote(
  d: Days & Pick<Dashboard, 'offline'>,
  previous: { from: string; to: string; partial: boolean; upTo: string | null },
): string {
  const one = d.from === d.to;
  const days =
    d.range === 'today' ? comparedWith(d, previous) : `${daysLabel(previous.from, previous.to)}`;
  const same = one ? '' : ', the same weekdays';
  if (!previous.partial) return `Compared with ${days}${same}.`;
  const at = previous.upTo
    ? `up to ${previous.upTo}`
    : "up to the same time on each location's clock";
  const why = previous.upTo && d.offline.length ? ', when the Relay last synced' : '';
  return `Compared with ${days}${same}, ${at}${one ? '' : ' on the last day'}${why}.`;
}

/** "today at 12:07", or "Dec 23 at 22:10", at the venue. */
export function venueTime(iso: string, now: string, timeZone: string): string {
  const day = (at: string) =>
    new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone });
  const time = new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  });
  return `${day(iso) === day(now) ? 'today' : day(iso)} at ${time}`;
}

/** Why there are no sales to show, in words. Null when there are some. */
export function noSales(d: Dashboard): { title: string; text: string } | null {
  if (!d.sales || d.sales.current.orders > 0 || d.sales.current.netMinor !== 0) return null;
  if (!d.sales.everSold)
    return { title: 'No sales yet', text: 'Your sales show up here after the first payment.' };
  if (d.day?.state === 'closed')
    return {
      title: 'Closed today',
      text: d.day.next
        ? `By your opening hours, you open next on ${weekday(d.day.next.day)} at ${minuteLabel(d.day.next.minute)}.`
        : 'Your opening hours have no open day in the next month.',
    };
  if (d.range === 'today')
    return { title: 'No sales yet today', text: 'The first bill paid today shows up here.' };
  return {
    title: 'No sales on these days',
    text: 'Choose other days to see what was sold.',
  };
}

export interface HourPoint {
  hour: number;
  now: number;
  /** The earlier day up to the time the comparison stops. */
  before: number;
  /** What the earlier day still brought after that; null up to that hour. */
  later: number | null;
}

/** The chart's hours in the order of the trading day, 08 to 22 at least, longer when there were sales outside them. */
export function hourPoints(d: Dashboard): HourPoint[] {
  if (!d.sales) return [];
  const { current, previous } = d.sales;
  const place = (hour: number) => (hour - d.dayRolloverHour + 24) % 24;
  const of = (rows: readonly { hour: number; netMinor: number }[]) =>
    new Map(rows.map((r) => [place(r.hour), r.netMinor]));
  const [now, before, full] = [
    of(current.byHour),
    of(previous.byHour),
    of(previous.fullByHour ?? []),
  ];
  const cut =
    previous.fullByHour && previous.upTo ? place(Number(previous.upTo.slice(0, 2))) : null;
  const used = [...now.keys(), ...before.keys(), ...full.keys(), place(8), place(22)];
  if (d.nowHour !== null) used.push(place(d.nowHour));
  const lo = Math.min(...used);
  const hi = Math.max(...used);
  return Array.from({ length: hi - lo + 1 }, (_, i) => {
    const p = lo + i;
    return {
      hour: (p + d.dayRolloverHour) % 24,
      now: now.get(p) ?? 0,
      before: before.get(p) ?? 0,
      later: cut !== null && p > cut ? (full.get(p) ?? 0) : null,
    };
  });
}

/** A round step for the axis (in cents) that gives at most four lines: 1, 2 or 5 times a power of ten dollars. */
export function axisStep(max: number): number {
  for (let ten = 100; ; ten *= 10)
    for (const n of [1, 2, 5]) if (n * ten * 4 >= max) return n * ten;
}

export const hourText = (h: number) => String(h).padStart(2, '0');

/** Sales report and export links for exactly the dashboard's days and location. */
export const reportQuery = (d: Dashboard, locationId: string | null) =>
  new URLSearchParams({
    range: 'custom',
    from: d.from,
    to: d.to,
    location: locationId ?? 'all',
    compare: 'none',
  }).toString();

/** The setup list in words; a step links to its page for people who may open it. */
export const SETUP_TEXT: Record<
  SetupStepKey,
  { title: string; text: string; page: HqPageKey | null }
> = {
  location: {
    title: 'Add your first venue',
    text: 'Its name, address and time zone.',
    page: 'locations',
  },
  tax: {
    title: 'Set your sales tax',
    text: 'The rate added on top of your menu prices.',
    page: 'menu-setup',
  },
  menu: { title: 'Build your menu', text: 'What you sell, and its price.', page: 'menu-items' },
  tables: {
    title: 'Lay out your tables',
    text: 'Skip this if you only sell takeaway.',
    page: 'tables',
  },
  staff: {
    title: 'Give your staff a PIN',
    text: 'They sign in on the terminal with it.',
    page: 'staff',
  },
  terminal: {
    title: 'Pair a terminal',
    text: 'The tablet you take orders on, or a Relay to keep working without internet.',
    page: 'devices',
  },
  sale: {
    title: 'Take your first payment',
    text: 'On the terminal. Cash needs an open cash drawer; card does not.',
    page: null,
  },
};

/** "2 of 6 done": what must be done, not the optional steps. */
export const setupProgress = (steps: NonNullable<Dashboard['setup']>) => {
  const needed = steps.filter((s) => !s.optional);
  return { done: needed.filter((s) => s.done).length, total: needed.length };
};

/** Before there is any location: nothing else can be set up yet. */
export const NOTHING_SET_UP: NonNullable<Dashboard['setup']> = SETUP_STEPS.map((s) => ({
  ...s,
  done: false,
}));

export const isOneDay = (d: Days) => daysBetween(d.from, d.to).length === 1;
