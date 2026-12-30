import { Calendar, cn, Popover, PopoverContent, PopoverTrigger } from '@tably/ui';
import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { dayHref, shortDay } from '../lib/dashboard';

const box =
  'flex h-4.5 shrink-0 items-center gap-1 rounded-md border bg-surface px-1 text-caption whitespace-nowrap text-foreground [&_svg]:size-2 [&_svg]:shrink-0';

/**
 * The trading day at the location HQ is on, never the browser's date. Picking another day opens the dashboard for it; for
 * somebody who may not see sales there is nothing to open, so it only says the day.
 */
export function TradingDay({
  day,
  place,
  canOpen,
  className,
}: {
  day: string;
  /** Whose day it is. */
  place: string;
  canOpen: boolean;
  className?: string;
}) {
  const navigate = useNavigate();
  const { key: visit, pathname, search } = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const query = new URLSearchParams(pathname === '/' ? search : '');
  const shown =
    query.get('range') === 'custom' && query.get('from') === query.get('to')
      ? query.get('from')
      : null;
  const text = (
    <>
      <CalendarDays aria-hidden />
      <time dateTime={day}>{shortDay(day)}</time>
    </>
  );
  if (!canOpen)
    return (
      <span title={`Trading day at ${place}`} className={cn(box, className)}>
        <span className="sr-only">Trading day at {place}: </span>
        {text}
      </span>
    );
  return (
    <Popover open={openAt === visit} onOpenChange={(open) => setOpenAt(open ? visit : null)}>
      <PopoverTrigger
        title={`Trading day at ${place}`}
        className={cn(
          box,
          'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-expanded:bg-muted',
          className,
        )}
      >
        {text}
        <span className="sr-only">, trading day at {place}. Open another day</span>
      </PopoverTrigger>
      <PopoverContent aria-label="Open the dashboard for a day" className="p-1.5">
        <Calendar
          today={day}
          value={shown}
          max={day}
          onPick={(d) => {
            setOpenAt(null);
            void navigate(dayHref(d, day));
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
