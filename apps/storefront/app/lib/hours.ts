import { MINUTES_PER_DAY, minuteLabel, periodLabel, type PublicStorefront } from '@tably/domain';

/** The local weekday, date (YYYY-MM-DD) and minute of `now` in the storefront's time zone. */
export function localNow(timezone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return {
    weekday,
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minute: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/**
 * "Open today 11:30 – 15:00, 17:00 – 02:00", "Open now until 01:00" (a period that opened yesterday and runs past
 * midnight), "Closed now · today ...", or "Closed today". A period belongs to the day it opens.
 */
export function todayLabel(
  store: Pick<PublicStorefront, 'timezone' | 'weekly' | 'closedDays'>,
  now = new Date(),
) {
  const { weekday, date, minute } = localNow(store.timezone, now);
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  const lateFromYesterday = store.closedDays.includes(yesterday)
    ? undefined
    : store.weekly.find(
        (p) => p.weekday === (weekday + 6) % 7 && p.closesMinute - MINUTES_PER_DAY > minute,
      );
  const today = store.closedDays.includes(date)
    ? []
    : store.weekly
        .filter((p) => p.weekday === weekday)
        .sort((a, b) => a.opensMinute - b.opensMinute);
  if (lateFromYesterday) {
    const until = `Open now until ${minuteLabel(lateFromYesterday.closesMinute)}`;
    return today.length === 0 ? until : `${until} · today ${today.map(periodLabel).join(', ')}`;
  }
  if (today.length === 0) return 'Closed today';
  const spans = today.map(periodLabel).join(', ');
  if (!today.some((p) => p.closesMinute > minute)) return `Closed now · today ${spans}`;
  return `Open today ${spans}`;
}
