import { minuteLabel, type PublicStorefront } from '@tably/domain';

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

/** "Open today 11:30 – 22:00", "Closed today" or "Closed now · opens 17:00". */
export function todayLabel(
  store: Pick<PublicStorefront, 'timezone' | 'weekly' | 'closedDays'>,
  now = new Date(),
) {
  const { weekday, date, minute } = localNow(store.timezone, now);
  if (store.closedDays.includes(date)) return 'Closed today';
  const today = store.weekly
    .filter((p) => p.weekday === weekday)
    .sort((a, b) => a.opensMinute - b.opensMinute);
  if (today.length === 0) return 'Closed today';
  const spans = today.map((p) => `${minuteLabel(p.opensMinute)} – ${minuteLabel(p.closesMinute)}`);
  const next = today.find((p) => p.closesMinute > minute);
  if (!next) return `Closed now · today ${spans.join(', ')}`;
  return `Open today ${spans.join(', ')}`;
}
