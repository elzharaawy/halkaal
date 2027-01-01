import type { HqKitchenBoard } from '@tably/domain';
import { Button, Card, cn, StatTile } from '@tably/ui';
import { AlertCircle, BarChart3, BellRing, Clock, History, Monitor } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { usePermissions } from '../components/bits';
import {
  KitchenHeader,
  KitchenNotice,
  TapProblem,
  useKitchenBoard,
  useServerNow,
  useTap,
} from '../components/hq-kitchen';
import { useClockOf } from '../components/location-clock';
import type { Clock as LocationClock } from '../lib/clock';
import { kitchenAction, loadKitchenBoard } from '../lib/hq-kitchen.server';
import {
  attentionOf,
  isUrgent,
  minutes,
  shortWhere,
  stationCards,
  stopwatch,
  ticketsOf,
  waited,
  type Attention,
  type StationCard,
} from '../lib/kitchen';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/kitchen';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen stations · Tably HQ' }];
export const handle: PageHandle = { section: 'Kitchen', title: 'Kitchen stations' };

export const loader = ({ request, context }: Route.LoaderArgs) =>
  loadKitchenBoard(request, context);
export const action = ({ request, context }: Route.ActionArgs) => kitchenAction(request, context);

const countPill =
  'inline-flex h-3 items-center rounded-full px-1 text-caption font-medium tabular-nums';

function Station({ s }: { s: StationCard }) {
  return (
    <Card role="listitem" aria-label={s.name} className="grid grid-cols-1 gap-1.5 p-2">
      <div className="flex h-3 items-center justify-between gap-1">
        <h4 className="min-w-0 truncate text-body-lg font-semibold">{s.name}</h4>
        {s.urgent > 0 ? (
          <span className={cn(countPill, 'shrink-0 bg-danger-soft text-danger')}>
            {s.urgent} urgent
          </span>
        ) : null}
      </div>
      <div className="flex justify-between gap-1">
        {(
          [
            ['New', s.new],
            ['Preparing', s.preparing],
            ['Ready', s.ready],
          ] as const
        ).map(([label, n]) => (
          <div key={label}>
            <b
              className={cn(
                'block text-display tabular-nums',
                n === 0 ? 'font-medium text-muted-foreground' : 'font-semibold',
              )}
            >
              {n}
            </b>
            <span className="block text-caption text-muted-foreground">{label}</span>
          </div>
        ))}
      </div>
      <dl className="grid gap-0.5 border-t pt-1.5 text-body-sm">
        <div className="flex justify-between gap-1">
          <dt className="text-muted-foreground">Oldest ticket</dt>
          <dd
            className={cn(
              'tabular-nums',
              s.urgent > 0 ? 'font-semibold text-danger' : 'font-medium',
            )}
          >
            {s.oldest === null ? '—' : stopwatch(s.oldest)}
          </dd>
        </div>
        <div className="flex justify-between gap-1">
          <dt className="text-muted-foreground">Average today</dt>
          <dd className="font-medium tabular-nums">
            {s.average === null ? '—' : stopwatch(s.average)}
          </dd>
        </div>
      </dl>
      <Button asChild variant="outline" className="w-full">
        <Link to={`/kitchen/orders?station=${s.id ?? 'none'}`}>Open station</Link>
      </Button>
    </Card>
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

function AttentionRow({ a }: { a: Attention }) {
  const Icon = ICON[a.kind];
  return (
    <li className="flex items-center gap-2 border-t px-2.5 py-1.5">
      <span
        aria-hidden
        className={cn(
          'flex size-5.5 shrink-0 items-center justify-center rounded-md',
          a.kind === 'late' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning',
        )}
      >
        <Icon className="size-2.5" />
      </span>
      <div className="min-w-0 flex-1 wrap-anywhere">
        <b className="block text-body font-medium">{a.title}</b>
        <span className="mt-0.25 block text-body-sm text-muted-foreground">{a.detail}</span>
      </div>
      <Button asChild variant="outline" size="sm">
        {a.orderId ? (
          <Link to={`/kitchen?order=${a.orderId}`} preventScrollReset>
            Open order
          </Link>
        ) : (
          <Link to="/kitchen/display">Open tickets</Link>
        )}
      </Button>
    </li>
  );
}

/** "since 6:45 PM", or the day when it was not today. */
const since = (at: string, now: number, clock: LocationClock) =>
  clock.isoDay(at) === clock.isoDay(now) ? clock.time(at) : clock.day(at);

function SoldOut({
  item,
  board,
  now,
  mayChange,
}: {
  item: HqKitchenBoard['soldOutItems'][number];
  board: HqKitchenBoard;
  now: number;
  mayChange: boolean;
}) {
  const clock = useClockOf()(board.location.id);
  const tap = useTap(board, item.id, now);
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
        {mayChange ? (
          <Button
            variant="outline"
            size="sm"
            aria-label={`${item.name} back on`}
            disabled={tap.busy}
            onClick={() => tap.send({ intent: 'back-on', itemId: item.id })}
          >
            Back on
          </Button>
        ) : null}
      </div>
      <TapProblem text={tap.problem} />
    </li>
  );
}

export default function KitchenStationsPage({ loaderData }: Route.ComponentProps) {
  const { board, behind } = useKitchenBoard(loaderData.board);
  const now = useServerNow(board.now);
  const clock = useClockOf()(board.location.id);
  const permissions = usePermissions();
  const tickets = ticketsOf(board);
  const today = tickets.filter((t) => !t.older);
  const count = (column: string) => today.filter((t) => t.column === column).length;
  const ready = today.filter((t) => t.column === 'ready');
  const urgent = today.filter((t) => isUrgent(t, now));
  const stations = stationCards(board, tickets, now);
  const attention = attentionOf(tickets, now, clock);
  const [late] = urgent;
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
      <KitchenNotice board={board} behind={behind} />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Active tickets"
          value={count('new') + count('preparing')}
          detail={`${count('new')} new · ${count('preparing')} preparing`}
        />
        <StatTile
          label="Ready to serve"
          value={ready.length}
          detail={
            ready.length
              ? `Longest wait ${minutes(Math.max(...ready.map((t) => waited(t, now))))}`
              : 'Nothing waits'
          }
        />
        <StatTile
          label="Over 15 min"
          value={urgent.length}
          detail={
            late
              ? `#${late.orderNumber} · ${shortWhere(late)} · ${late.stationName}`
              : 'All on time'
          }
        />
        <StatTile
          label="Average ticket time"
          value={board.averageTicketSeconds === null ? '—' : stopwatch(board.averageTicketSeconds)}
          detail={`${board.doneToday} ${board.doneToday === 1 ? 'ticket' : 'tickets'} done today`}
        />
      </div>

      <section aria-label="Stations" className="grid grid-cols-1 gap-1.5">
        <div className="flex min-h-3.5 flex-wrap items-center justify-between gap-1">
          <h3 className="text-body-lg font-semibold">Stations</h3>
          <span className="text-body-sm text-muted-foreground tabular-nums">
            Tickets of today · updated {clock.timeWithSeconds(board.now)}
          </span>
        </div>
        {stations.length > 0 ? (
          <div
            role="list"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
          >
            {stations.map((s) => (
              <Station key={s.id ?? 'none'} s={s} />
            ))}
          </div>
        ) : (
          <Card className="p-2.5 text-body text-muted-foreground">
            No stations yet. Add them under Menus, Categories &amp; tax.
          </Card>
        )}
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
                <AttentionRow key={a.key} a={a} />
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
                <SoldOut
                  key={i.id}
                  item={i}
                  board={board}
                  now={now}
                  mayChange={permissions.includes('menu:manage')}
                />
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
