import { addDays } from '@tably/domain';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import * as React from 'react';
import { cn } from '../lib/cn';
import { Button } from './button';

/*
 * Days are "2026-12-30" and the maths is in UTC, so what the browser takes for today, or its time zone, never plays a part.
 */
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  return (day: string) => f.format(utc(day));
};
const monthName = format({ month: 'long', year: 'numeric' });
const longDay = format({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The same day `n` months on, or that month's last day when it is shorter. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0));
  last.setUTCDate(Math.min(d, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

/** The weeks of a month, Sunday first; null = a day of the month before or after. */
export function monthWeeks(day: string): (string | null)[][] {
  const first = `${day.slice(0, 7)}-01`;
  const days: (string | null)[] = Array.from({ length: utc(first).getUTCDay() }, () => null);
  for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d);
  while (days.length % 7) days.push(null);
  return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
}

export interface CalendarProps {
  /** Marked as today: the location's day, never the browser's. */
  today: string;
  /** The day chosen, if any. */
  value?: string | null;
  /** The last day that can be chosen. */
  max?: string;
  onPick: (day: string) => void;
  className?: string;
}

/**
 * One month to pick a day from. Arrow keys move by day and week, Home and End to the ends of the week, Page Up and Page
 * Down by month. It takes the focus when it appears.
 */
export function Calendar({ today, value = null, max, onPick, className }: CalendarProps) {
  const within = (day: string) => (max && day > max ? max : day);
  const [at, setAt] = React.useState(within(value ?? today));
  const grid = React.useRef<HTMLTableElement>(null);
  const focus = () => grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  // The first focus, and after a key: not after the month buttons, which keep it.
  const byKey = React.useRef(true);
  React.useEffect(() => {
    if (byKey.current) focus();
    byKey.current = false;
  }, [at]);

  const title = React.useId();
  const month = at.slice(0, 7);
  const lastMonth = !!max && month >= max.slice(0, 7);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const weekday = utc(at).getUTCDay();
    const to = {
      ArrowLeft: () => addDays(at, -1),
      ArrowRight: () => addDays(at, 1),
      ArrowUp: () => addDays(at, -7),
      ArrowDown: () => addDays(at, 7),
      Home: () => addDays(at, -weekday),
      End: () => addDays(at, 6 - weekday),
      PageUp: () => addMonths(at, -1),
      PageDown: () => addMonths(at, 1),
    }[e.key];
    if (!to) return;
    e.preventDefault();
    const next = within(to());
    if (next === at) return;
    byKey.current = true;
    setAt(next);
  };

  return (
    <div className={cn('grid gap-1', className)}>
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous month"
          onClick={() => setAt(addMonths(at, -1))}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <span id={title} aria-live="polite" className="text-body font-semibold">
          {monthName(at)}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next month"
          disabled={lastMonth}
          onClick={() => setAt(within(addMonths(at, 1)))}
        >
          <ChevronRight aria-hidden />
        </Button>
      </div>
      <table ref={grid} role="grid" aria-labelledby={title} onKeyDown={onKeyDown}>
        <thead>
          <tr>
            {WEEKDAYS.map((d) => (
              <th
                key={d}
                scope="col"
                abbr={d}
                className="h-3 w-4.5 text-center text-caption font-medium text-muted-foreground"
              >
                {d.slice(0, 2)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {monthWeeks(at).map((week, i) => (
            <tr key={i}>
              {week.map((day, j) => (
                <td key={day ?? j} role="gridcell" aria-selected={day ? day === value : undefined}>
                  {day ? (
                    <button
                      type="button"
                      tabIndex={day === at ? 0 : -1}
                      disabled={!!max && day > max}
                      aria-label={longDay(day)}
                      aria-current={day === today ? 'date' : undefined}
                      onClick={() => onPick(day)}
                      className={cn(
                        'flex size-4.5 items-center justify-center rounded-md text-body-sm tabular-nums hover:bg-muted',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                        'disabled:pointer-events-none disabled:opacity-40',
                        day === today && 'font-semibold text-primary',
                        day === value && 'bg-primary text-on-primary hover:bg-primary-hover',
                      )}
                    >
                      {Number(day.slice(8))}
                    </button>
                  ) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
