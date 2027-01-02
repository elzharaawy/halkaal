/**
 * Times as they read on the clock of a location. HQ is drawn on a server and opened from anywhere, so a time is never
 * formatted without saying whose clock: components take one from `useClock()` (`components/location-clock.tsx`).
 */
export function clockOf(timeZone: string) {
  const format = (options: Intl.DateTimeFormatOptions) => {
    const f = new Intl.DateTimeFormat('en-US', { ...options, timeZone });
    return (iso: string | number | Date) => f.format(new Date(iso));
  };
  const time = format({ hour: 'numeric', minute: '2-digit' });
  const day = format({ month: 'short', day: 'numeric' });
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  });
  /** The calendar date there: "2026-12-25". */
  const isoDay = (at: string | number | Date) => parts.format(new Date(at));
  const dayTime = format({
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return {
    timeZone,
    /** "9:05 PM" */
    time,
    /** "9:05:22 PM" */
    timeWithSeconds: format({ hour: 'numeric', minute: '2-digit', second: '2-digit' }),
    /** "Dec 25" */
    day,
    /** "Fri, Dec 25" */
    weekday: format({ weekday: 'short', month: 'short', day: 'numeric' }),
    /** "Dec 25, 2026" */
    date: format({ month: 'short', day: 'numeric', year: 'numeric' }),
    /** "Dec 25, 9:05 PM" */
    dayTime,
    /** "Dec 25, 2026, 9:05 PM" */
    dateTime: format({ dateStyle: 'medium', timeStyle: 'short' }),
    isoDay,
    /** "4:00 – 11:00 PM", "10:00 AM – 5:00 PM": AM or PM once when both ends are in the same half of the day. */
    range(from: string, to: string): string {
      const [start, end] = [time(from), time(to)];
      const sameHalf =
        start.slice(-2) === end.slice(-2) && Date.parse(to) - Date.parse(from) < 12 * 3_600_000;
      return `${sameHalf ? start.slice(0, -3) : start} – ${end}`;
    },
    /** "just now", "5 min ago" for the last hour; then "6:12 PM" today and "Dec 24, 9:14 PM" before. */
    ago(iso: string, now: string | number | Date): string {
      const minutes = Math.floor((new Date(now).getTime() - Date.parse(iso)) / 60_000);
      if (minutes < 1) return 'just now';
      if (minutes < 60) return `${minutes} min ago`;
      return isoDay(iso) === isoDay(now) ? time(iso) : dayTime(iso);
    },
    /** "Today 9:05 PM", "Yesterday 9:05 PM", then "Dec 25 9:05 PM". */
    recent(iso: string, now: number | Date = new Date()): string {
      const then = isoDay(iso);
      const today = isoDay(now);
      const before = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10);
      const label = then === today ? 'Today' : then === before ? 'Yesterday' : day(iso);
      return `${label} ${time(iso)}`;
    },
  };
}

export type Clock = ReturnType<typeof clockOf>;
