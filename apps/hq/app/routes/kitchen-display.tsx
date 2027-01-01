import type { HqKitchenBoard } from '@tably/domain';
import { Button, Card, cn } from '@tably/ui';
import { Maximize, Minimize, RotateCcw, SquareKanban } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useFullScreen } from '../components/full-screen';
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
  cooked,
  cookedTone,
  displayTicketsOf,
  leftToMake,
  pack,
  personOf,
  stationChips,
  stopwatch,
  waitsForWaiter,
  whereOf,
  type BoardTicket,
} from '../lib/kitchen';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/kitchen-display';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen display · Tably HQ' }];
export const handle: PageHandle = { section: 'Kitchen', title: 'Kitchen display' };

export const loader = ({ request, context }: Route.LoaderArgs) =>
  loadKitchenBoard(request, context);
export const action = ({ request, context }: Route.ActionArgs) => kitchenAction(request, context);

const COLUMN_LABEL = { new: 'New', preparing: 'Preparing', ready: 'Ready' };
const HEAD = { none: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' };

function BigTicket({
  ticket,
  board,
  now,
  /** The order panel opens beside the page, where nobody in full screen sees it. */
  plain,
}: {
  ticket: BoardTicket;
  board: HqKitchenBoard;
  now: number;
  plain: boolean;
}) {
  const clock = useClockOf()(board.location.id);
  const tap = useTap(board, ticket.id, now);
  /** Everything else is made: the waiter has to answer about the rest. */
  const stuck = leftToMake(ticket).length === 0 && waitsForWaiter(ticket);
  const number = <span className="font-bold text-on-primary">#{ticket.orderNumber}</span>;
  return (
    <Card role="listitem" aria-label={`Ticket #${ticket.orderNumber}`} className="overflow-hidden">
      <div
        className={cn(
          'flex h-6.5 items-center justify-between gap-1 px-2 text-title-sm font-bold text-on-primary tabular-nums',
          HEAD[cookedTone(ticket, now)],
        )}
      >
        {plain ? number : <OrderLink id={ticket.orderId}>{number}</OrderLink>}
        <span>{ticket.older ? clock.day(ticket.sentAt) : stopwatch(cooked(ticket, now))}</span>
      </div>
      <div className="grid grid-cols-1 gap-1.5 px-2 pt-1.5 pb-2">
        <div>
          <p className="text-body-sm font-medium">{whereOf(ticket, clock)}</p>
          <div className="mt-0.5 flex items-center justify-between gap-1 text-body-sm text-muted-foreground">
            <span className="min-w-0 truncate">
              {[COLUMN_LABEL[ticket.column], personOf(ticket)].filter(Boolean).join(' · ')}
            </span>
            <span className="inline-flex h-3 max-w-[60%] shrink-0 items-center rounded-sm bg-muted px-1 text-caption font-medium">
              <span className="truncate">{ticket.stationName}</span>
            </span>
          </div>
        </div>
        <TicketItems lines={ticket.lines} serverName={ticket.serverName} large />
        <Button
          variant="outline"
          className="h-5.5 w-full text-body-lg"
          disabled={tap.busy || stuck || closedBecause(board) !== null}
          onClick={() => tap.send({ intent: 'bump', ticketId: ticket.id })}
        >
          {tap.asked ? 'Sending to the kitchen…' : stuck ? 'Waiting for the waiter' : 'Bump'}
        </Button>
        <TapProblem text={tap.problem} />
      </div>
    </Card>
  );
}

/** As many columns as tickets fit beside each other; null until the page is measured. */
function useColumns() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [columns, setColumns] = useState<number | null>(null);
  useEffect(() => {
    if (!el) return;
    const seen = new ResizeObserver(([e]) =>
      setColumns(Math.min(6, Math.max(1, Math.floor((e!.contentRect.width + 16) / 256)))),
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [el]);
  return [setEl, columns] as const;
}

function Tickets({
  tickets,
  label,
  ...card
}: {
  tickets: readonly BoardTicket[];
  label: string;
  board: HqKitchenBoard;
  now: number;
  plain: boolean;
}) {
  const [measure, columns] = useColumns();
  return (
    <div
      ref={measure}
      role="list"
      aria-label={label}
      className={cn(
        'grid items-start gap-2',
        // What the server draws, before the page knows how wide it is.
        columns === null && 'sm:grid-cols-2 xl:grid-cols-4',
      )}
      style={
        columns === null ? undefined : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }
      }
    >
      {pack(tickets, columns ?? 4).map((stack, i) => (
        <div key={i} role="presentation" className="grid min-w-0 grid-cols-1 gap-2">
          {stack.map((t) => (
            <BigTicket key={t.id} ticket={t} {...card} />
          ))}
        </div>
      ))}
    </div>
  );
}

export default function KitchenDisplayPage({ loaderData }: Route.ComponentProps) {
  const { board, behind } = useKitchenBoard(loaderData.board);
  const now = useServerNow(board.now);
  const clock = useClockOf()(board.location.id);
  const [station, open] = useStation(board.stations);
  const recall = useTap(board, null, now);
  const page = useRef<HTMLDivElement>(null);
  const screen = useFullScreen();
  const all = displayTicketsOf(board);
  const shown = atStation(all, station);
  const today = shown.filter((t) => !t.older);
  const older = shown.filter((t) => t.older);
  const urgent = today.filter((t) => cookedTone(t, now) === 'danger').length;
  const average =
    station === 'all'
      ? board.averageTicketSeconds
      : (board.stationPace.find((p) => p.stationId === (station === 'none' ? null : station))
          ?.averageSeconds ?? null);
  const card = { board, now, plain: screen.on };
  return (
    <div
      ref={page}
      className={cn(
        'grid grid-cols-1 content-start gap-3',
        // Full screen shows this part of the page alone: the browser gives it no background and no edges of its own.
        screen.on && 'overflow-y-auto bg-background p-3',
      )}
    >
      <KitchenHeader
        title="Kitchen display"
        description="Large tickets for the kitchen screen. Bump a ticket when it is ready to serve."
        place={board.location}
      >
        <Button
          variant="outline"
          disabled={recall.busy || closedBecause(board) !== null}
          onClick={() => recall.send({ intent: 'recall' })}
        >
          <RotateCcw aria-hidden />
          {recall.asked ? 'Sending to the kitchen…' : 'Recall last bumped'}
        </Button>
        <Button asChild variant="outline">
          <Link to="/kitchen/orders">
            <SquareKanban aria-hidden /> Board view
          </Link>
        </Button>
        {screen.supported ? (
          <Button onClick={() => screen.toggle(page.current)}>
            {screen.on ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            {screen.on ? 'Exit full screen' : 'Full screen'}
          </Button>
        ) : null}
      </KitchenHeader>
      <KitchenNotice board={board} behind={behind} />
      <TapProblem text={recall.problem} />
      <StationBar chips={stationChips(board.stations, all, station)} open={station} onOpen={open}>
        <div className="flex flex-wrap items-center gap-2">
          <ColourKey
            colours={[
              { tone: 'success', label: 'On time' },
              { tone: 'warning', label: '10 min' },
              { tone: 'danger', label: '15 min' },
            ]}
          />
          <time className="text-title font-bold whitespace-nowrap tabular-nums">
            {clock.timeWithSeconds(now)}
          </time>
        </div>
      </StationBar>
      <p className="text-body text-muted-foreground tabular-nums">
        <b className="font-semibold text-foreground">
          {today.length} active {today.length === 1 ? 'ticket' : 'tickets'}
        </b>
        {average === null
          ? ' · none finished yet today'
          : ` · average ticket time ${stopwatch(average)} today`}
        {` · ${urgent} over 15 min`}
      </p>
      {today.length > 0 ? (
        <Tickets tickets={today} label="Active tickets" {...card} />
      ) : (
        <Nothing
          title="All caught up"
          detail="Orders sent to the kitchen show here by themselves."
        />
      )}
      {older.length > 0 ? (
        <>
          <h3 className="text-body font-semibold">
            {older.length} from earlier days
            <span className="font-normal text-muted-foreground">
              {' '}
              · bump them if they were made
            </span>
          </h3>
          <Tickets tickets={older} label="Tickets from earlier days" {...card} />
        </>
      ) : null}
    </div>
  );
}
