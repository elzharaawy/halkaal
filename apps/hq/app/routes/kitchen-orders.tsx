import type { HqKitchenBoard } from '@tably/domain';
import { Button, Card, cn } from '@tably/ui';
import { Clock, Monitor } from 'lucide-react';
import { Link } from 'react-router';
import {
  ColourKey,
  KitchenHeader,
  KitchenNotice,
  Nothing,
  StationBar,
  TapProblem,
  TicketItems,
  useKitchenBoard,
  useServerNow,
  useStation,
  useTap,
} from '../components/hq-kitchen';
import { useClockOf } from '../components/location-clock';
import { OrderLink } from '../components/order-panel';
import { kitchenAction, loadKitchenBoard } from '../lib/hq-kitchen.server';
import {
  atStation,
  closedBecause,
  minutes,
  personOf,
  stationChips,
  stepsOf,
  ticketsOf,
  toneOf,
  waited,
  whereOf,
  type BoardTicket,
  type Column,
} from '../lib/kitchen';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/kitchen-orders';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen orders · Tably HQ' }];
export const handle: PageHandle = { section: 'Kitchen', title: 'Kitchen orders' };

export const loader = ({ request, context }: Route.LoaderArgs) =>
  loadKitchenBoard(request, context);
export const action = ({ request, context }: Route.ActionArgs) => kitchenAction(request, context);

const pill =
  'inline-flex h-3 shrink-0 items-center gap-0.5 px-1 text-caption font-medium whitespace-nowrap';

const COLUMNS: Record<
  Column,
  { title: string; hint: string; count: string; button: string; empty: string; emptyHint: string }
> = {
  new: {
    title: 'New orders',
    hint: 'Not started',
    count: 'bg-muted text-foreground',
    button: 'Start cooking',
    empty: 'No new orders',
    emptyHint: 'Orders sent to the kitchen show here.',
  },
  preparing: {
    title: 'Preparing',
    hint: 'Being made',
    count: 'bg-warning-soft text-warning',
    button: 'Mark ready',
    empty: 'Nothing is being made',
    emptyHint: 'Tap “Start cooking” on a new order.',
  },
  ready: {
    title: 'Ready to serve',
    hint: 'Waiting at the pass',
    count: 'bg-success-soft text-success',
    button: 'Mark served',
    empty: 'Nothing waits at the pass',
    emptyHint: 'Food that is ready and not served yet shows here.',
  },
};

function TicketCard({
  ticket,
  board,
  now,
}: {
  ticket: BoardTicket;
  board: HqKitchenBoard;
  now: number;
}) {
  const clock = useClockOf()(board.location.id);
  const tap = useTap(board, ticket.id, now);
  const ready = ticket.column === 'ready';
  const steps = ready ? [] : stepsOf(ticket);
  /** Everything else is made: the waiter has to answer about the rest. */
  const stuck = !ready && steps.length === 0;
  const tone = toneOf(ticket, now);
  const time = minutes(waited(ticket, now));
  return (
    <Card
      role="listitem"
      aria-label={`Ticket #${ticket.orderNumber}`}
      className="grid grid-cols-1 gap-1.5 p-2"
    >
      <div>
        <div className="flex flex-wrap items-start justify-between gap-x-1 gap-y-0.5">
          <div className="flex min-w-0 items-center gap-1 text-body-lg tabular-nums">
            <OrderLink id={ticket.orderId}>
              <span className="font-bold text-foreground">#{ticket.orderNumber}</span>
            </OrderLink>
            <span className={cn(pill, 'min-w-0 shrink rounded-sm bg-muted text-muted-foreground')}>
              <span className="truncate">{ticket.stationName}</span>
            </span>
          </div>
          <span
            className={cn(
              pill,
              'rounded-full text-body-sm tabular-nums',
              tone === 'danger' && 'bg-danger-soft text-danger',
              tone === 'warning' && 'bg-warning-soft text-warning',
              tone === 'none' && 'pr-0 text-muted-foreground',
            )}
          >
            <Clock className="size-1.75" aria-hidden />
            {ticket.older ? clock.day(ticket.sentAt) : ready ? `Ready ${time}` : time}
          </span>
        </div>
        <p className="text-body-sm text-muted-foreground">
          {[whereOf(ticket, clock), personOf(ticket)].filter(Boolean).join(' · ')}
        </p>
      </div>
      <TicketItems lines={ticket.lines} serverName={ticket.serverName} />
      <Button
        className="w-full"
        disabled={tap.busy || stuck || closedBecause(board) !== null}
        onClick={() =>
          tap.send(
            ready
              ? { intent: 'served', ticketId: ticket.id }
              : { intent: 'steps', ticketId: ticket.id, steps: JSON.stringify(steps) },
          )
        }
      >
        {tap.asked
          ? 'Sending to the kitchen…'
          : stuck
            ? 'Waiting for the waiter'
            : COLUMNS[ticket.column].button}
      </Button>
      <TapProblem text={tap.problem} />
    </Card>
  );
}

function BoardColumn({
  column,
  tickets,
  board,
  now,
}: {
  column: Column;
  tickets: readonly BoardTicket[];
  board: HqKitchenBoard;
  now: number;
}) {
  const look = COLUMNS[column];
  const mine = tickets.filter((t) => t.column === column);
  const today = mine.filter((t) => !t.older);
  const older = mine.filter((t) => t.older);
  const cards = (list: readonly BoardTicket[], label: string) => (
    <div role="list" aria-label={label} className="grid grid-cols-1 gap-1.5">
      {list.map((t) => (
        <TicketCard key={t.id} ticket={t} board={board} now={now} />
      ))}
    </div>
  );
  return (
    <section aria-label={look.title} className="grid min-w-0 grid-cols-1 gap-1.5">
      <header className="flex h-3.5 items-center gap-1">
        <h3 className="text-body-lg font-semibold whitespace-nowrap">{look.title}</h3>
        <span className={cn(pill, 'rounded-full tabular-nums', look.count)}>{today.length}</span>
        <span className="ml-auto min-w-0 truncate text-body-sm text-muted-foreground">
          {look.hint}
        </span>
      </header>
      {today.length > 0 ? (
        cards(today, look.title)
      ) : (
        <Nothing title={look.empty} detail={look.emptyHint} />
      )}
      {older.length > 0 ? (
        <>
          <h4 className="mt-1 text-body-sm font-medium text-muted-foreground">
            From earlier days · {older.length}
          </h4>
          {cards(older, `${look.title} from earlier days`)}
        </>
      ) : null}
    </section>
  );
}

export default function KitchenOrdersPage({ loaderData }: Route.ComponentProps) {
  const { board, behind } = useKitchenBoard(loaderData.board);
  const now = useServerNow(board.now);
  const [station, open] = useStation(board.stations);
  const all = ticketsOf(board);
  const shown = atStation(all, station);
  return (
    <div className="grid grid-cols-1 gap-3">
      <KitchenHeader
        title="Kitchen orders"
        description="Move each ticket forward as the kitchen works through it. Oldest first."
        place={board.location}
      >
        <Button asChild variant="outline">
          <Link to="/kitchen/display">
            <Monitor aria-hidden /> Open kitchen display
          </Link>
        </Button>
      </KitchenHeader>
      <KitchenNotice board={board} behind={behind} />
      <StationBar chips={stationChips(board.stations, all, station)} open={station} onOpen={open}>
        <ColourKey
          colours={[
            { tone: 'warning', label: 'Over 10 min' },
            { tone: 'danger', label: 'Over 15 min' },
          ]}
        />
      </StationBar>
      <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-3">
        {(['new', 'preparing', 'ready'] as const).map((c) => (
          <BoardColumn key={c} column={c} tickets={shown} board={board} now={now} />
        ))}
      </div>
    </div>
  );
}
