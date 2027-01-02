import type { HqKitchenBoard, KitchenTicket, SubscriptionView } from '@tably/domain';
import { useKitchen, type Kitchen, type StationFilter, type TapState } from '@tably/ui/kitchen';
import { WifiOff } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useRouteLoaderData, useSearchParams } from 'react-router';
import type { Clock } from '../lib/clock';
import { askedOf, closedBecause, stationIn } from '../lib/kitchen';
import { hqItems, hqKitchen } from '../lib/kitchen-client';
import { usePermissions } from './bits';
import { useClockOf } from './location-clock';
import { OrderLink } from './order-panel';

const READ_MS = 5_000;
/** While the Relay was asked for something: it answers in a second or two. */
const WAITING_MS = 1_500;

const isCloud = (b: HqKitchenBoard) => b.link === 'cloud';
const howOften = (b: HqKitchenBoard | null) =>
  b?.asked.some((a) => a.status === 'waiting') ? WAITING_MS : READ_MS;

interface Layout {
  currentLocationId: string | null;
  subscription: Pick<SubscriptionView, 'access'> | null;
}
const useLayout = () => useRouteLoaderData<Layout>('routes/app-layout');

/**
 * The shared kitchen board (`@tably/ui/kitchen`) with HQ behind it, for one location: a page gives it a `key` by location.
 * Without a Relay a tap shows at once, as on the kitchen screen; with one it shows once the Relay made it.
 */
export function useHqKitchen(loaded: HqKitchenBoard) {
  const { id } = loaded.location;
  const server = useMemo(() => hqKitchen(id), [id]);
  const items = useMemo(() => hqItems(id), [id]);
  const kitchen: Kitchen<HqKitchenBoard> = useKitchen(server, {
    loaded,
    every: howOften,
    atOnce: isCloud,
    whileSeen: true,
  });
  const clock = useClockOf()(id);
  const permissions = usePermissions();
  const mayOnlyLook = useLayout()?.subscription?.access === 'read_only';
  const board = kitchen.board!;
  const { now } = kitchen;
  const closed = closedBecause(board, now, clock);
  // What is sold out is HQ's own, so an old Relay takes it too; one that is away would not hear of it.
  const maySell =
    permissions.includes('menu:manage') && !mayOnlyLook && board.link !== 'relay_offline';
  return {
    kitchen,
    board,
    now,
    clock,
    permissions,
    /** Why the Relay keeps this page from changing anything. */
    closed,
    /** Nothing here can work, so no button is shown. */
    readOnly: mayOnlyLook || closed !== null,
    /** One missed answer is no reason to stop anybody. */
    cutOff:
      kitchen.missed > 1
        ? `This page cannot reach Tably right now. This is the kitchen as it was at ${clock.time(board.now)}; you can tap again when the connection is back.`
        : null,
    items: maySell ? items : null,
    tap: (ticketId: string | null): TapState => askedOf(board, ticketId, now),
  };
}
export type HqKitchen = ReturnType<typeof useHqKitchen>;

/** The station the page shows, kept in its address too. */
export function useStation(stations: readonly { id: string }[]) {
  const [params, setParams] = useSearchParams();
  const named = params.get('station');
  const [seen, setSeen] = useState(named);
  const [station, setStation] = useState(() => stationIn(params, stations));
  // A link to the page while it is open.
  if (named !== seen) {
    setSeen(named);
    setStation(stationIn(params, stations));
  }
  const open = (to: StationFilter) => {
    setStation(to);
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        if (to === 'all') next.delete('station');
        else next.set('station', to);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  };
  return [station, open] as const;
}

/** Title, one line and the page's buttons. */
export function KitchenHeader({
  title,
  description,
  place,
  children,
}: {
  title: string;
  description: string;
  place: { id: string; name: string };
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-display font-bold">{title}</h2>
        <p className="mt-0.5 text-body text-muted-foreground">
          {/* With "All locations" in the sidebar, nothing else says whose kitchen this is. */}
          {useLayout()?.currentLocationId === place.id ? null : (
            <b className="font-medium text-foreground">{place.name} · </b>
          )}
          {description}
        </p>
      </div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

/** Why the page only shows: the Relay is away, and how old the picture is, or it is too old. */
export function KitchenNotice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p
      role="status"
      className="flex shrink-0 items-start gap-1 rounded-lg bg-warning-soft px-2 py-1.5 text-body-sm text-foreground"
    >
      <WifiOff className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
      {text}
    </p>
  );
}

/** A ticket's name, which opens its order beside the page. */
export const orderTitle = (ticket: KitchenTicket, name: string) => (
  <OrderLink id={ticket.orderId}>
    <span className="font-semibold text-foreground">{name}</span>
  </OrderLink>
);

/** "6:47:22 PM" on the location's clock. */
export const KitchenClock = ({ clock, now }: { clock: Clock; now: number }) => (
  <time className="shrink-0 text-title font-bold whitespace-nowrap tabular-nums">
    {clock.timeWithSeconds(now)}
  </time>
);
