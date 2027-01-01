import { KITCHEN_LATE_MINUTES, type KitchenBoard } from '@tably/domain';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { stationCards, type StationCard, type StationChip, type StationFilter } from './board';

const NUMBERS = [
  { key: 'new', label: 'New', tone: 'text-info' },
  { key: 'preparing', label: 'Preparing', tone: 'text-primary' },
  { key: 'ready', label: 'Ready', tone: 'text-success' },
  { key: 'urgent', label: 'Urgent', tone: 'text-danger' },
] as const;

export const STATIONS_HINT = `Tickets of today. Ready: finished, and not served yet. Urgent: waiting ${KITCHEN_LATE_MINUTES} minutes or longer.`;

/** One station's numbers. `open` draws the button or the link around them; what only HQ shows goes below. */
export function StationTile({
  card,
  open,
  children,
}: {
  card: StationCard;
  open: (numbers: ReactNode, props: { className: string; 'aria-label': string }) => ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-xl border bg-surface',
        card.urgent > 0 ? 'border-danger' : 'border-border',
      )}
    >
      {open(
        <>
          <span className="flex items-baseline justify-between gap-1">
            <span className="truncate text-title-sm font-semibold">{card.label}</span>
            {card.older > 0 ? (
              <span className="shrink-0 text-body text-warning">
                {card.older} from an earlier day
              </span>
            ) : null}
          </span>
          <span className="grid grid-cols-4 gap-1">
            {NUMBERS.map((n) => (
              <span key={n.key} className="flex min-w-0 flex-col">
                <span
                  className={cn(
                    'text-[28px]/[32px] font-semibold tabular-nums',
                    card[n.key] > 0 ? n.tone : 'text-muted-foreground',
                  )}
                >
                  {card[n.key]}
                </span>
                <span className="truncate text-body text-muted-foreground">{n.label}</span>
              </span>
            ))}
          </span>
        </>,
        {
          className: cn(
            'flex flex-1 flex-col gap-2 rounded-xl p-2 text-left transition-colors hover:bg-muted',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
          ),
          'aria-label': `${card.label}: ${NUMBERS.map((n) => `${card[n.key]} ${n.label.toLowerCase()}`).join(', ')}${
            card.older > 0 ? `, ${card.older} from an earlier day` : ''
          }`,
        },
      )}
      {children}
    </div>
  );
}

/** Where a kitchen screen begins that has not chosen its station yet: tickets of today, per station. */
export function StartPage({
  board,
  now,
  onOpen,
}: {
  board: KitchenBoard;
  now: number;
  onOpen: (station: StationFilter) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto px-2 py-3 lg:px-4">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="text-[32px]/[40px] font-bold">Choose a station</h1>
          <p className="text-body text-muted-foreground">{STATIONS_HINT}</p>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-2">
          {stationCards(board, now).map((card) => (
            <StationTile
              key={card.value}
              card={card}
              open={(numbers, props) => (
                <button type="button" onClick={() => onOpen(card.value)} {...props}>
                  {numbers}
                </button>
              )}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** One station at a time, or all of them. */
export function StationChips({
  chips,
  open,
  onOpen,
  className,
}: {
  chips: readonly StationChip[];
  open: StationFilter;
  onOpen: (station: StationFilter) => void;
  className?: string;
}) {
  return (
    <nav
      aria-label="Stations"
      className={cn(
        'flex min-w-0 flex-1 gap-1 overflow-x-auto p-0.5 [scrollbar-width:none]',
        className,
      )}
    >
      {chips.map((c) => (
        <button
          key={c.value}
          type="button"
          aria-pressed={open === c.value}
          onClick={() => onOpen(c.value)}
          className={cn(
            'flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-body font-medium transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
            open === c.value
              ? 'bg-primary text-on-primary'
              : 'bg-muted text-foreground hover:bg-border',
          )}
        >
          {c.label}
          <span className={open === c.value ? undefined : 'text-muted-foreground'}>{c.count}</span>
        </button>
      ))}
    </nav>
  );
}
