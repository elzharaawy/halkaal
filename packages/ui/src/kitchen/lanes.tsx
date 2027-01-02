import {
  KITCHEN_LATE_MINUTES,
  KITCHEN_WARN_MINUTES,
  type KitchenBoard,
  type KitchenTicket,
} from '@tably/domain';
import { useState } from 'react';
import { cn } from '../lib/cn';
import { byDay, byLane, dayOf, LANES, type Lane } from './board';
import { TicketCard, type CardContext } from './ticket-card';
import { LANE } from './tones';

const tickets = (n: number) => `${n} ${n === 1 ? 'ticket' : 'tickets'}`;

const EMPTY: Record<Lane, string> = {
  start: 'All caught up. New tickets appear here as soon as a terminal sends them.',
  cooking: 'Nothing is being cooked.',
  finish: 'Nothing to bump.',
};

/**
 * Side by side where three cards fit (a 1024px screen of its own; the compact ones in less), else one lane at a time. By
 * the room the lanes have: HQ has its sidebar beside them, and a scrollbar.
 */
const WIDE = {
  large: {
    grid: '@min-[930px]:grid-cols-3',
    tabs: '@min-[930px]:hidden',
    lane: '@min-[930px]:flex',
  },
  compact: {
    grid: '@min-[680px]:grid-cols-3',
    tabs: '@min-[680px]:hidden',
    lane: '@min-[680px]:flex',
  },
};

/** The three lanes. `fill`: they take the height there is and each scrolls on its own; else the page scrolls. */
export function Lanes({
  board,
  shown,
  fill,
  ...card
}: {
  board: Pick<KitchenBoard, 'olderTicketIds' | 'location'>;
  shown: KitchenTicket[];
  fill: boolean;
} & CardContext) {
  const [tab, setTab] = useState<Lane>('start');
  const { today, older } = byDay(board, shown);
  const lanes = byLane(today);
  const before = byLane(older);
  const wide = card.compact ? WIDE.compact : WIDE.large;
  const cards = (lane: Lane, list: KitchenTicket[], old: boolean) =>
    list.map((t) => (
      <TicketCard
        key={t.id}
        ticket={t}
        lane={lane}
        day={old ? dayOf(t.sentAt, board.location.timezone) : null}
        {...card}
      />
    ));
  return (
    <section
      aria-labelledby="open-tickets"
      className={cn('@container flex flex-col gap-1.5', fill && 'min-h-0 flex-1')}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <h2 id="open-tickets" className="text-[20px]/[26px] font-semibold">
          Open tickets
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 text-body text-muted-foreground">
          <span>
            Showing {today.length} kitchen {today.length === 1 ? 'ticket' : 'tickets'}
            {older.length > 0 ? ` · ${older.length} from an earlier day` : ''}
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
      <div
        role="group"
        aria-label="Lanes"
        className={cn('grid shrink-0 grid-cols-3 gap-1', wide.tabs)}
      >
        {LANES.map((lane) => (
          <button
            key={lane}
            type="button"
            aria-pressed={tab === lane}
            aria-label={`${LANE[lane].title}: ${tickets(lanes[lane].length)}`}
            onClick={() => setTab(lane)}
            className={cn(
              'flex min-h-7 flex-wrap items-center justify-center gap-x-1 rounded-md border px-0.5 text-body-lg font-semibold transition-colors',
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
      <div className={cn('grid grid-cols-1 gap-2', fill && 'min-h-0 flex-1', wide.grid)}>
        {LANES.map((lane) => (
          <section
            key={lane}
            aria-label={LANE[lane].title}
            className={cn(
              'min-w-0 flex-col gap-1.5',
              fill && 'min-h-0',
              tab === lane ? 'flex' : 'hidden',
              wide.lane,
            )}
          >
            {/* One lane at a time: the tab says it. */}
            <header
              className={cn(
                'hidden shrink-0 items-center rounded-xl border bg-surface px-1.5',
                card.compact ? 'h-7 gap-1' : 'h-9 gap-1.5',
                wide.lane,
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'flex shrink-0 items-center justify-center rounded-md font-medium',
                  card.compact ? 'size-3.5 text-caption' : 'size-4.75 text-body',
                  LANE[lane].mark,
                )}
              >
                {LANE[lane].no}
              </span>
              <div className="min-w-0 flex-1">
                <h3
                  className={cn(
                    'truncate font-semibold',
                    card.compact ? 'text-body-lg' : 'text-title-sm',
                  )}
                >
                  {LANE[lane].title}
                </h3>
                {card.compact ? null : (
                  <p className="truncate text-caption text-muted-foreground">{LANE[lane].text}</p>
                )}
              </div>
              <span
                className={cn(
                  'flex shrink-0 items-center rounded-md bg-muted px-1 text-body font-medium tabular-nums',
                  card.compact ? 'h-3' : 'h-4.5',
                )}
              >
                {card.compact ? (
                  <>
                    {lanes[lane].length}
                    <span className="sr-only">
                      {' '}
                      {lanes[lane].length === 1 ? 'ticket' : 'tickets'}
                    </span>
                  </>
                ) : (
                  tickets(lanes[lane].length)
                )}
              </span>
            </header>
            <div
              className={cn('flex flex-col gap-1.5', fill && 'min-h-0 flex-1 overflow-y-auto pb-2')}
            >
              {cards(lane, lanes[lane], false)}
              {lanes[lane].length === 0 ? (
                <p className="px-1.5 py-1 text-body text-muted-foreground">{EMPTY[lane]}</p>
              ) : null}
              {before[lane].length > 0 ? (
                <>
                  <h4 className="mt-1 shrink-0 px-1.5 text-body font-semibold text-muted-foreground">
                    From earlier days · {before[lane].length}
                  </h4>
                  {cards(lane, before[lane], true)}
                </>
              ) : null}
            </div>
          </section>
        ))}
      </div>
    </section>
  );
}
