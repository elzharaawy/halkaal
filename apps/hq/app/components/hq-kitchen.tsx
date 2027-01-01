import { kitchenStateOf, openAskOf, type HqKitchenBoard, type KitchenLine } from '@tably/domain';
import { cn } from '@tably/ui';
import { AlertCircle, AlertTriangle, Check, WifiOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFetcher, useRouteLoaderData, useSearchParams } from 'react-router';
import {
  askedOf,
  closedBecause,
  isAlert,
  isOff,
  shortName,
  stationIn,
  type StationChip,
  type StationFilter,
} from '../lib/kitchen';
import type { ActionResult } from './bits';

const READ_MS = 5_000;
/** While the Relay was asked for something: it answers in a second or two. */
const WAITING_MS = 1_500;

/**
 * The board, kept up to date while somebody looks at it. Of what the page loaded and what was read since, the newest
 * counts. A read that fails changes nothing: the last board stays, and after a second one the page says so (`behind`).
 */
export function useKitchenBoard(loaded: HqKitchenBoard): {
  board: HqKitchenBoard;
  behind: boolean;
} {
  const [read, setRead] = useState(loaded);
  const [missed, setMissed] = useState(0);
  const board = read.location.id === loaded.location.id && read.now > loaded.now ? read : loaded;
  const locationId = loaded.location.id;
  const every = board.asked.some((a) => a.status === 'waiting') ? WAITING_MS : READ_MS;
  useEffect(() => {
    const left = new AbortController();
    let busy = false;
    const again = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const res = await fetch(`/kitchen/board?location=${locationId}`, {
          signal: AbortSignal.any([left.signal, AbortSignal.timeout(10_000)]),
        });
        if (!res.ok) throw new Error(String(res.status));
        setRead((await res.json()) as HqKitchenBoard);
        setMissed(0);
      } catch {
        if (!left.signal.aborted) setMissed((n) => n + 1);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void again(), every);
    const back = () => void again();
    document.addEventListener('visibilitychange', back);
    return () => {
      left.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [locationId, every]);
  return { board, behind: missed > 1 };
}

/** The server's clock, every second: the timers must not depend on how the clock of this computer is set. */
export function useServerNow(now: string): number {
  const at = Date.parse(now);
  const [time, setTime] = useState(at);
  /** How far this computer's clock is behind. The quickest answer says it best. */
  const gap = useRef<number | null>(null);
  useEffect(() => {
    const seen = at - Date.now();
    gap.current =
      gap.current === null || Math.abs(seen - gap.current) > 5_000
        ? seen
        : Math.max(seen, gap.current);
    const timer = setInterval(() => setTime(Date.now() + gap.current!), 1_000);
    return () => clearInterval(timer);
  }, [at]);
  return Math.max(time, at);
}

/** The station the page shows, kept in its address. */
export function useStation(stations: readonly { id: string }[]) {
  const [params, setParams] = useSearchParams();
  const open = (station: StationFilter) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        if (station === 'all') next.delete('station');
        else next.set('station', station);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  return [stationIn(params, stations), open] as const;
}

/** A button of the kitchen: sent here, on its way to the Relay, or why it did not work. */
export function useTap(board: HqKitchenBoard, ticketId: string | null, now: number) {
  const fetcher = useFetcher<ActionResult>();
  const asked = askedOf(board, ticketId, now);
  const [answer, setAnswer] = useState({ data: fetcher.data, at: 0 });
  if (fetcher.data !== answer.data) setAnswer({ data: fetcher.data, at: now });
  // Not for ever: the card goes on changing, and the message does not.
  const refused =
    answer.data && !answer.data.ok && now - answer.at < 30_000 ? answer.data.error : null;
  return {
    send: (fields: Record<string, string>) =>
      void fetcher.submit({ locationId: board.location.id, ...fields }, { method: 'post' }),
    busy: fetcher.state !== 'idle' || asked.waiting,
    /** It waits for the location's Relay. */
    asked: asked.waiting,
    problem: fetcher.state === 'idle' ? (refused ?? asked.problem) : null,
  };
}

/** Title, one line and the page's buttons, as the three designs draw them. */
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
  const layout = useRouteLoaderData<{ currentLocationId: string | null }>('routes/app-layout');
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-display font-bold">{title}</h2>
        <p className="mt-0.5 text-body text-muted-foreground">
          {/* With "All locations" in the sidebar, nothing else says whose kitchen this is. */}
          {layout?.currentLocationId === place.id ? null : (
            <b className="font-medium text-foreground">{place.name} · </b>
          )}
          {description}
        </p>
      </div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

/** Why the page cannot be used as usual: the Relay is away or too old, or this page lost the server. */
export function KitchenNotice({ board, behind }: { board: HqKitchenBoard; behind: boolean }) {
  const text = behind
    ? 'This page cannot reach Tably right now, so it is not up to date. It keeps trying.'
    : closedBecause(board);
  if (!text) return null;
  return (
    <p
      role="status"
      className="flex items-start gap-1 rounded-lg bg-warning-soft px-2 py-1.5 text-body-sm text-foreground"
    >
      <WifiOff className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
      {text}
    </p>
  );
}

export function StationBar({
  chips,
  open,
  onOpen,
  children,
}: {
  chips: readonly StationChip[];
  open: StationFilter;
  onOpen: (station: StationFilter) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-5 flex-wrap items-center justify-between gap-2">
      <div
        role="group"
        aria-label="Stations"
        className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5"
      >
        {chips.map((c) => (
          <button
            key={c.value}
            type="button"
            aria-pressed={c.value === open}
            onClick={() => onOpen(c.value)}
            className={cn(
              'inline-flex h-4 shrink-0 items-center gap-0.75 rounded-md px-1.5 text-body-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              'aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm',
            )}
          >
            {c.label}
            <span className="font-medium tabular-nums opacity-75">{c.count}</span>
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

const DOT = { success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' };

/** What the colours of the timers mean. */
export function ColourKey({
  colours,
}: {
  colours: readonly { tone: keyof typeof DOT; label: string }[];
}) {
  return (
    <div className="flex items-center gap-2 text-body-sm whitespace-nowrap text-muted-foreground">
      {colours.map((c) => (
        <span key={c.label} className="inline-flex items-center gap-0.75">
          <span aria-hidden className={cn('size-1.25 rounded-xs', DOT[c.tone])} />
          {c.label}
        </span>
      ))}
    </div>
  );
}

/** A ticket's items. `large` for the kitchen display. */
export function TicketItems({
  lines,
  serverName,
  large = false,
}: {
  lines: readonly KitchenLine[];
  serverName: string | null;
  large?: boolean;
}) {
  const waiter = shortName(serverName) ?? 'the waiter';
  const small = 'col-start-2 flex items-center gap-0.5 text-body-sm [&_svg]:size-1.75';
  return (
    <ul className={cn('grid wrap-anywhere', large ? 'gap-1' : 'gap-0.5')}>
      {lines.map((l) => {
        const off = isOff(l);
        const ask = off ? null : openAskOf(l);
        const kept = !off && l.kitchen?.ask?.status === 'kept' && !l.kitchen.readyAt;
        const { state } = kitchenStateOf(l);
        return (
          <li
            key={l.id}
            className={cn(
              'grid',
              large
                ? 'grid-cols-[32px_minmax(0,1fr)] text-body-lg'
                : 'grid-cols-[28px_minmax(0,1fr)] text-body',
              off && 'text-muted-foreground line-through',
            )}
          >
            <b className="font-semibold tabular-nums">{l.quantity}×</b>
            <span className={cn(large && 'font-medium')}>
              {l.name}
              {off ? <span className="sr-only"> (cancelled)</span> : null}
            </span>
            {l.modifiers.map((m, i) => (
              <small key={`${m}-${i}`} className={cn(small, 'text-muted-foreground')}>
                + {m}
              </small>
            ))}
            {l.note ? (
              isAlert(l.note) ? (
                <small className={cn(small, 'font-semibold text-danger')}>
                  <AlertTriangle className="shrink-0" aria-hidden />
                  {l.note}
                </small>
              ) : (
                <small className={cn(small, 'text-muted-foreground')}>{l.note}</small>
              )
            ) : null}
            {ask ? (
              <small className={cn(small, 'font-medium text-warning')}>
                <AlertCircle className="shrink-0" aria-hidden />
                Can’t make · asked {waiter}
              </small>
            ) : null}
            {kept ? (
              <small className={cn(small, 'font-medium text-info')}>
                {shortName(l.kitchen!.ask!.answeredByName) ?? waiter} said to make it
              </small>
            ) : null}
            {/* Further than the rest of its ticket. */}
            {!off &&
            (state === 'served' ||
              (state === 'ready' && lines.some((x) => !isOff(x) && !x.kitchen?.readyAt))) ? (
              <small className={cn(small, 'font-medium text-success')}>
                <Check className="shrink-0" aria-hidden />
                {state === 'served' ? 'Served' : 'Ready'}
              </small>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function TapProblem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="text-body-sm text-danger">
      {text}
    </p>
  ) : null;
}

export function Nothing({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="rounded-lg border border-dashed px-2 py-4 text-center">
      <p className="text-body font-medium">{title}</p>
      <p className="mt-0.25 text-body-sm text-muted-foreground">{detail}</p>
    </div>
  );
}
