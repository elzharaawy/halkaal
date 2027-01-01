import { KITCHEN_LATE_MINUTES, type KitchenBoard } from '@tably/domain';
import { cn } from '@tably/ui';
import { stationCards, type StationCard, type StationFilter } from './board';

const NUMBERS = [
  { key: 'new', label: 'New', tone: 'text-info' },
  { key: 'preparing', label: 'Preparing', tone: 'text-primary' },
  { key: 'ready', label: 'Ready', tone: 'text-success' },
  { key: 'urgent', label: 'Urgent', tone: 'text-danger' },
] as const;

function Station({ card, onOpen }: { card: StationCard; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${card.label}: ${NUMBERS.map((n) => `${card[n.key]} ${n.label.toLowerCase()}`).join(', ')}`}
      className={cn(
        'flex flex-col gap-2 rounded-xl border bg-surface p-2 text-left transition-colors hover:bg-muted',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        card.urgent > 0 ? 'border-danger' : 'border-border',
      )}
    >
      <span className="flex items-baseline justify-between gap-1">
        <span className="truncate text-title-sm font-semibold">{card.label}</span>
        {card.older > 0 ? (
          <span className="shrink-0 text-body text-warning">{card.older} from an earlier day</span>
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
    </button>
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
    <main className="min-h-0 flex-1 overflow-auto px-2 py-3 lg:px-4">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="text-[32px]/[40px] font-bold">Choose a station</h1>
          <p className="text-body text-muted-foreground">
            Tickets of today. Ready: finished, and not served yet. Urgent: waiting{' '}
            {KITCHEN_LATE_MINUTES} minutes or longer.
          </p>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-2">
          {stationCards(board, now).map((card) => (
            <Station key={card.value} card={card} onOpen={() => onOpen(card.value)} />
          ))}
        </div>
      </div>
    </main>
  );
}
