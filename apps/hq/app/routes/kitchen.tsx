import type { HqKitchenBoard } from '@tably/domain';
import { Button, Card, cn, StatTile } from '@tably/ui';
import {
  formatElapsed,
  STATIONS_HINT,
  stationCards,
  StationTile,
  type StationCard,
} from '@tably/ui/kitchen';
import { AlertCircle, BarChart3, BellRing, Clock, History, Monitor } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  KitchenHeader,
  KitchenNotice,
  useHqKitchen,
  type HqKitchen,
} from '../components/hq-kitchen';
import type { Clock as LocationClock } from '../lib/clock';
import { loadKitchenBoard } from '../lib/hq-kitchen.server';
import { attentionOf, figuresOf, minutes, paceOf, type Attention } from '../lib/kitchen';
import { tapIn } from '../lib/kitchen-client';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/kitchen';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen stations · Tably HQ' }];
export const handle: PageHandle = { section: 'Kitchen', title: 'Kitchen stations' };

export const loader = ({ request, context }: Route.LoaderArgs) =>
  loadKitchenBoard(request, context);

const countPill =
  'inline-flex h-3 items-center rounded-full px-1 text-caption font-medium tabular-nums';

/** The card of the kitchen screen's start page, with what only HQ adds below it. */
function Station({ card, board, now }: { card: StationCard; board: HqKitchenBoard; now: number }) {
  const { oldest, average } = paceOf(board, card.value, now);
  return (
    <StationTile
      card={card}
      open={(numbers, props) => (
        <Link
          to={card.value === 'all' ? '/kitchen/display' : `/kitchen/display?station=${card.value}`}
          {...props}
        >
          {numbers}
        </Link>
      )}
    >
      <dl className="mx-2 grid gap-0.5 border-t py-1.5 text-body-sm">
        <div className="flex justify-between gap-1">
          <dt className="text-muted-foreground">Oldest ticket</dt>
          <dd
            className={cn(
              'tabular-nums',
              card.urgent > 0 ? 'font-semibold text-danger' : 'font-medium',
            )}
          >
            {oldest === null ? '—' : formatElapsed(oldest)}
          </dd>
        </div>
        <div className="flex justify-between gap-1">
          <dt className="text-muted-foreground">Average today</dt>
          <dd className="font-medium tabular-nums">
            {average === null ? '—' : formatElapsed(average)}
          </dd>
        </div>
      </dl>
    </StationTile>
  );
}

function CardHead({
  title,
  count,
  tone,
  children,
}: {
  title: string;
  count: number;
  tone: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-7 items-center justify-between gap-1 px-2.5">
      <h3 className="flex items-center gap-1 text-body-lg font-semibold">
        {title}
        <span className={cn(countPill, tone)}>{count}</span>
      </h3>
      {children}
    </div>
  );
}

const ICON = { late: Clock, ask: AlertCircle, ready: BellRing, older: History };

/** What became of a tap here, in words. */
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="text-body-sm font-medium text-danger">
      {text}
    </p>
  ) : null;

/** A button of this page for a ticket or an item: whether it is on its way, and what went wrong. */
function stateOf({ kitchen, tap }: HqKitchen, id: string) {
  const asked = tap(id);
  return {
    waiting: asked.waiting || kitchen.sending.includes(id),
    problem: kitchen.notice?.about === id ? kitchen.notice.text : asked.problem,
  };
}

function AttentionRow({ a, view }: { a: Attention; view: HqKitchen }) {
  const Icon = ICON[a.kind];
  const ticketId = view.readOnly ? null : a.toServe;
  const { waiting, problem } = stateOf(view, a.toServe ?? '');
  return (
    <li className="grid gap-0.5 border-t px-2.5 py-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          aria-hidden
          className={cn(
            'flex size-5.5 shrink-0 items-center justify-center rounded-md',
            a.kind === 'late' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning',
          )}
        >
          <Icon className="size-2.5" />
        </span>
        <div className="min-w-25 flex-1 wrap-anywhere">
          <b className="block text-body font-medium">{a.title}</b>
          <span className="mt-0.25 block text-body-sm text-muted-foreground">{a.detail}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {ticketId ? (
            <Button
              variant="outline"
              size="sm"
              disabled={waiting || view.cutOff !== null}
              onClick={() =>
                void view.kitchen.change(
                  ticketId,
                  () => tapIn({ tap: 'served', locationId: view.board.location.id, ticketId }),
                  'Could not mark it served',
                )
              }
            >
              {waiting ? 'Sending to the kitchen…' : 'Mark served'}
            </Button>
          ) : null}
          <Button asChild variant="outline" size="sm">
            {a.orderId ? (
              <Link to={`/kitchen?order=${a.orderId}`} preventScrollReset>
                Open order
              </Link>
            ) : (
              <Link to="/kitchen/display">Open tickets</Link>
            )}
          </Button>
        </div>
      </div>
      <Problem text={problem} />
    </li>
  );
}

/** "since 6:45 PM", or the day when it was not today. */
const since = (at: string, now: number, clock: LocationClock) =>
  clock.isoDay(at) === clock.isoDay(now) ? clock.time(at) : clock.day(at);

function SoldOut({
  item,
  view,
}: {
  item: HqKitchenBoard['soldOutItems'][number];
  view: HqKitchen;
}) {
  const { board, now, clock, items } = view;
  const { waiting, problem } = stateOf(view, item.id);
  return (
    <li className="grid gap-0.5 border-t px-2.5 py-1.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <b className="block text-body font-medium">{item.name}</b>
          <span className="mt-0.25 block text-body-sm text-muted-foreground">
            {item.stationName ?? item.categoryName}
            {item.since ? ` · since ${since(item.since, now, clock)}` : ''}
          </span>
        </div>
        {items ? (
          <Button
            variant="outline"
            size="sm"
            aria-label={`${item.name} back on`}
            disabled={waiting || view.cutOff !== null}
            onClick={() =>
              void view.kitchen.change(
                item.id,
                () =>
                  tapIn({
                    tap: 'sell',
                    locationId: board.location.id,
                    itemId: item.id,
                    isAvailable: true,
                  }),
                'Could not put it back on',
              )
            }
          >
            Back on
          </Button>
        ) : null}
      </div>
      <Problem text={problem} />
    </li>
  );
}

function Stations({ loaded }: { loaded: HqKitchenBoard }) {
  const view = useHqKitchen(loaded);
  const { board, now, clock, permissions, closed } = view;
  const figures = figuresOf(board, now);
  const attention = attentionOf(board, now, clock);
  return (
    <div className="grid grid-cols-1 gap-3">
      <KitchenHeader
        title="Kitchen stations"
        description="How far each station is, and what needs a hand now."
        place={board.location}
      >
        {permissions.includes('reports:read') ? (
          <Button asChild variant="outline">
            <Link to="/reports/operations/kitchen">
              <BarChart3 aria-hidden /> Kitchen times
            </Link>
          </Button>
        ) : null}
        <Button asChild>
          <Link to="/kitchen/display">
            <Monitor aria-hidden /> Open kitchen display
          </Link>
        </Button>
      </KitchenHeader>
      <KitchenNotice text={closed} />
      <KitchenNotice text={view.cutOff} />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Active tickets"
          value={figures.fresh + figures.preparing}
          detail={`${figures.fresh} new · ${figures.preparing} preparing`}
        />
        <StatTile
          label="Ready to serve"
          value={figures.ready}
          detail={
            figures.longestWait === null
              ? 'Nothing waits'
              : `Longest wait ${minutes(figures.longestWait)}${
                  figures.onPaidBills > 0 ? ` · ${figures.onPaidBills} more on paid bills` : ''
                }`
          }
        />
        <StatTile
          label="Over 15 min"
          value={figures.urgent}
          detail={
            figures.late
              ? `#${figures.late.orderNumber} · ${figures.late.where} · ${figures.late.station}`
              : 'All on time'
          }
        />
        <StatTile
          label="Average ticket time"
          value={
            board.averageTicketSeconds === null ? '—' : formatElapsed(board.averageTicketSeconds)
          }
          detail={`${board.doneToday} ${board.doneToday === 1 ? 'ticket' : 'tickets'} done today`}
        />
      </div>

      <section aria-label="Stations" className="grid grid-cols-1 gap-1.5">
        <div className="flex min-h-3.5 flex-wrap items-center justify-between gap-1">
          <h3 className="text-body-lg font-semibold">Stations</h3>
          <span className="text-body-sm text-muted-foreground tabular-nums">
            Updated {clock.timeWithSeconds(board.now)}
          </span>
        </div>
        <p className="text-body-sm text-muted-foreground">
          {STATIONS_HINT}
          {board.stations.length === 0
            ? ' There are no stations yet: add them under Menus, Categories & tax.'
            : ''}
        </p>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(288px,100%),1fr))] gap-2">
          {stationCards(board, now).map((card) => (
            <Station key={card.value} card={card} board={board} now={now} />
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 items-start gap-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card role="region" aria-label="Needs attention" className="overflow-hidden">
          <CardHead
            title="Needs attention"
            count={attention.length}
            tone={attention.length ? 'bg-warning-soft text-warning' : 'bg-muted text-foreground'}
          />
          {attention.length > 0 ? (
            <ul>
              {attention.map((a) => (
                <AttentionRow key={a.key} a={a} view={view} />
              ))}
            </ul>
          ) : (
            <p className="border-t px-2.5 py-2 text-body-sm text-muted-foreground">
              Nothing needs a hand right now.
            </p>
          )}
        </Card>
        <Card role="region" aria-label="Sold out" className="overflow-hidden">
          <CardHead
            title="Sold out"
            count={board.soldOutItems.length}
            tone="bg-muted text-foreground"
          >
            {permissions.includes('menu:manage') ? (
              <Link
                to="/menu/availability"
                className="rounded-sm text-body-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Item availability
              </Link>
            ) : null}
          </CardHead>
          {board.soldOutItems.length > 0 ? (
            <ul>
              {board.soldOutItems.map((i) => (
                <SoldOut key={i.id} item={i} view={view} />
              ))}
            </ul>
          ) : (
            <p className="border-t px-2.5 py-2 text-body-sm text-muted-foreground">
              Everything on the menu is available.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}

export default function KitchenStationsPage({ loaderData }: Route.ComponentProps) {
  return <Stations key={loaderData.board.location.id} loaded={loaderData.board} />;
}
