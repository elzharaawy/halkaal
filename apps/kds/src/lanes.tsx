import { KITCHEN_LATE_MINUTES, KITCHEN_WARN_MINUTES, type KitchenTicket } from '@tably/domain';
import { cn } from '@tably/ui';
import { useState } from 'react';
import { byLane, LANES, type Lane } from './board';
import { TicketCard, type ItemActions } from './ticket-card';
import { LANE } from './tones';

const tickets = (n: number) => `${n} ${n === 1 ? 'ticket' : 'tickets'}`;

const EMPTY: Record<Lane, string> = {
  start: 'All caught up. New tickets appear here as soon as a terminal sends them.',
  cooking: 'Nothing is being cooked.',
  finish: 'Nothing to bump.',
};

/** Three lanes beside each other; below 1024px one at a time. Each scrolls on its own. */
export function Lanes({
  shown,
  courseNames,
  now,
  cutOff,
  onAction,
  itemActions,
}: {
  shown: KitchenTicket[];
  courseNames: readonly string[];
  now: number;
  cutOff: boolean;
  onAction: (ticket: KitchenTicket, lane: Lane) => void;
  itemActions: (ticket: KitchenTicket) => ItemActions;
}) {
  const [tab, setTab] = useState<Lane>('start');
  const lanes = byLane(shown);
  return (
    <section aria-labelledby="open-tickets" className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <h2 id="open-tickets" className="text-[20px]/[26px] font-semibold">
          Open tickets
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 text-body text-muted-foreground">
          <span>
            Showing {shown.length} kitchen {shown.length === 1 ? 'ticket' : 'tickets'}
          </span>
          <ul aria-label="Timer colours" className="flex items-center gap-2">
            <li className="flex items-center gap-1">
              <span className="size-1 rounded-full bg-warning" aria-hidden /> Approaching ·{' '}
              {KITCHEN_WARN_MINUTES} min
            </li>
            <li className="flex items-center gap-1">
              <span className="size-1 rounded-full bg-danger" aria-hidden /> Over target ·{' '}
              {KITCHEN_LATE_MINUTES} min
            </li>
          </ul>
        </div>
      </div>
      <div role="group" aria-label="Lanes" className="grid shrink-0 grid-cols-3 gap-1 lg:hidden">
        {LANES.map((lane) => (
          <button
            key={lane}
            type="button"
            aria-pressed={tab === lane}
            aria-label={`${LANE[lane].title}: ${tickets(lanes[lane].length)}`}
            onClick={() => setTab(lane)}
            className={cn(
              'flex h-7 items-center justify-center gap-1 rounded-md border text-body-lg font-semibold transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              tab === lane ? 'border-primary bg-primary-soft' : 'bg-surface hover:bg-muted',
            )}
          >
            {LANE[lane].title}
            <span className="rounded-sm bg-muted px-1 text-body tabular-nums">
              {lanes[lane].length}
            </span>
          </button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 gap-2 lg:grid-cols-3">
        {LANES.map((lane) => (
          <section
            key={lane}
            aria-label={LANE[lane].title}
            className={cn(
              'min-h-0 min-w-0 flex-col gap-1.5 lg:flex',
              tab === lane ? 'flex' : 'hidden',
            )}
          >
            {/* Below 1024px the tab says it. */}
            <header className="hidden h-9 shrink-0 items-center gap-1.5 rounded-xl border bg-surface px-1.5 lg:flex">
              <span
                aria-hidden
                className={cn(
                  'flex size-4.75 shrink-0 items-center justify-center rounded-md text-body font-medium',
                  LANE[lane].mark,
                )}
              >
                {LANE[lane].no}
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-title-sm font-semibold">{LANE[lane].title}</h3>
                <p className="truncate text-caption text-muted-foreground">{LANE[lane].text}</p>
              </div>
              <span className="flex h-4.5 shrink-0 items-center rounded-md bg-muted px-1 text-body font-medium tabular-nums">
                {tickets(lanes[lane].length)}
              </span>
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pb-2">
              {lanes[lane].map((t) => (
                <TicketCard
                  key={t.id}
                  ticket={t}
                  lane={lane}
                  courseNames={courseNames}
                  now={now}
                  cutOff={cutOff}
                  onAction={() => onAction(t, lane)}
                  {...itemActions(t)}
                />
              ))}
              {lanes[lane].length === 0 ? (
                <p className="px-1.5 py-1 text-body text-muted-foreground">{EMPTY[lane]}</p>
              ) : null}
            </div>
          </section>
        ))}
      </div>
    </section>
  );
}
