import { courseName, type KitchenBoard, type KitchenItem, type KitchenTicket } from '@tably/domain';
import {
  BrandMark,
  Button,
  Card,
  cn,
  ConnectionStatus,
  Modal,
  ModalContent,
  PinPad,
  useRelayLink,
} from '@tably/ui';
import { RotateCcw, ServerOff, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, chosenStation, deviceToken, relayLink } from './api';
import {
  byCourse,
  elapsedSeconds,
  filterTickets,
  formatElapsed,
  isAlertNote,
  packColumns,
  stationChips,
  summary,
  ticketSubtitle,
  ticketTitle,
  ticketTone,
  unseenWithoutStation,
  type StationFilter,
  type TicketTone,
} from './board';
import { useOnline } from './use-online';

const POLL_MS = 5_000;
/** Target ticket column width in px (design: five 362px columns on a 1920px screen). */
const COLUMN_PX = 360;

const TONE: Record<TicketTone, { card: string; header: string; timer: string; bump: string }> = {
  late: {
    card: 'border-danger',
    header: 'bg-danger-soft',
    timer: 'text-danger',
    bump: 'bg-danger hover:bg-danger/90',
  },
  warn: {
    card: 'border-warning',
    header: 'bg-warning-soft',
    timer: 'text-warning',
    bump: 'bg-primary hover:bg-primary/90',
  },
  fresh: {
    card: 'border-info',
    header: 'bg-info-soft',
    timer: 'text-info',
    bump: 'bg-primary hover:bg-primary/90',
  },
  normal: {
    card: 'border-border',
    header: 'bg-muted',
    timer: 'text-foreground',
    bump: 'bg-primary hover:bg-primary/90',
  },
};

const clock = (now: number) =>
  new Date(now).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

function useNow(everyMs = 1_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** How many columns of tickets fit the board's width. */
function useColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(5);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      setColumns(Math.max(1, Math.floor((width + 16) / (COLUMN_PX + 16))));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, columns] as const;
}

function PairScreen({ onPaired, onRelay }: { onPaired: () => void; onRelay: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-3 text-foreground">
      <Card className="flex w-full max-w-52 flex-col items-center gap-3 p-4">
        <div className="flex items-center gap-1.5">
          <BrandMark />
          <div>
            <h1 className="text-title font-semibold">Pair this kitchen display</h1>
            <p className="text-body text-muted-foreground">
              {onRelay
                ? 'On the venue PC, open the Relay console, go to Terminals and choose “Add a tablet” (Kitchen screen). Scan the QR code, or enter its code here.'
                : 'In HQ, open Devices, choose Pair a device, pick Kitchen display and enter the code here.'}
            </p>
          </div>
        </div>
        <PinPad
          length={6}
          label="Pairing code"
          disabled={busy}
          error={error}
          onComplete={async (code) => {
            setBusy(true);
            setError(null);
            try {
              const paired = await api.pair(code);
              deviceToken.set(paired.deviceToken);
              onPaired();
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Could not pair');
            } finally {
              setBusy(false);
            }
          }}
        />
      </Card>
    </main>
  );
}

function TicketCard({
  ticket,
  courseNames,
  now,
  busy,
  onBump,
}: {
  ticket: KitchenTicket;
  courseNames: readonly string[];
  now: number;
  busy: boolean;
  onBump: () => void;
}) {
  const seconds = elapsedSeconds(ticket, now);
  const tone = TONE[ticketTone(seconds)];
  const title = ticketTitle(ticket);
  return (
    <article
      aria-label={`Ticket ${title}`}
      className={cn('flex flex-col overflow-hidden rounded-lg border-2 bg-surface', tone.card)}
    >
      <header className={cn('flex items-start justify-between gap-2 px-2 py-1.5', tone.header)}>
        <div className="min-w-0">
          <h2 className="truncate text-title font-bold">{title}</h2>
          <p
            className={cn(
              'truncate text-body',
              ticket.online ? 'font-semibold text-info' : 'text-muted-foreground',
            )}
          >
            {ticket.online ? (
              <span aria-hidden className="mr-0.5 inline-block size-1 rounded-full bg-info" />
            ) : null}
            {ticketSubtitle(ticket)}
          </p>
        </div>
        <time
          aria-label={`Waiting ${formatElapsed(seconds)}`}
          className={cn('text-display font-bold tabular-nums', tone.timer)}
        >
          {formatElapsed(seconds)}
        </time>
      </header>
      <div className="flex flex-col gap-1 px-2 py-1.5">
        {byCourse(ticket.lines).map(([course, lines]) => (
          <section key={course} className="flex flex-col gap-0.5">
            <h3 className="text-caption font-semibold uppercase text-muted-foreground">
              {courseName(courseNames, course)}
            </h3>
            <ul className="flex flex-col gap-0.5">
              {lines.map((l) => {
                const isVoid = l.status === 'void';
                return (
                  <li
                    key={l.id}
                    className={cn(
                      'grid grid-cols-[40px_1fr] text-title-sm',
                      isVoid && 'text-muted-foreground line-through',
                    )}
                  >
                    <span className="font-semibold tabular-nums">{l.quantity}×</span>
                    <span className="font-semibold">
                      {l.name}
                      {isVoid ? <span className="sr-only"> (void)</span> : null}
                    </span>
                    {l.seat !== null ? (
                      <span className="col-start-2 text-body text-muted-foreground">
                        Seat {l.seat}
                      </span>
                    ) : null}
                    {l.modifiers.map((m) => (
                      <span key={m} className="col-start-2 text-body text-muted-foreground">
                        + {m}
                      </span>
                    ))}
                    {l.note ? (
                      isAlertNote(l.note) ? (
                        <span className="col-start-2 text-body font-bold uppercase text-danger">
                          ! {l.note}
                        </span>
                      ) : (
                        <span className="col-start-2 text-body text-muted-foreground">
                          {l.note}
                        </span>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={onBump}
        aria-label={`Bump ${title}`}
        className={cn(
          'mt-auto h-8 text-title-sm font-semibold text-on-primary transition-colors disabled:opacity-60',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground',
          tone.bump,
        )}
      >
        Bump
      </button>
    </article>
  );
}

function EightySixDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [items, setItems] = useState<KitchenItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    api.items().then(
      (r) => live && setItems(r.items),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load items'),
    );
    return () => {
      live = false;
    };
  }, [open]);

  const groups = useMemo(() => {
    const map = new Map<string, KitchenItem[]>();
    for (const i of items ?? []) map.set(i.categoryName, [...(map.get(i.categoryName) ?? []), i]);
    return [...map.entries()];
  }, [items]);

  const toggle = async (item: KitchenItem) => {
    setSaving(item.id);
    setError(null);
    try {
      const updated = await api.setAvailable(item.id, !item.isAvailable);
      setItems((all) => all?.map((i) => (i.id === updated.id ? updated : i)) ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
    } finally {
      setSaving(null);
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent
        title="86 an item"
        description="Mark an item as sold out. Terminals stop offering it straight away."
        className="max-w-90"
      >
        {error ? (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        ) : null}
        {items === null && !error ? (
          <p className="text-body text-muted-foreground">Loading…</p>
        ) : null}
        <div className="flex max-h-[60dvh] flex-col gap-2 overflow-auto">
          {groups.map(([category, list]) => (
            <section key={category} className="flex flex-col gap-1">
              <h3 className="text-caption font-semibold uppercase text-muted-foreground">
                {category}
              </h3>
              <div className="grid grid-cols-3 gap-1">
                {list.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    aria-pressed={!i.isAvailable}
                    disabled={saving === i.id}
                    onClick={() => void toggle(i)}
                    className={cn(
                      'flex h-7 items-center justify-between gap-1 rounded-md border px-1.5 text-left text-body-lg font-semibold transition-colors disabled:opacity-60',
                      i.isAvailable
                        ? 'border-border bg-surface hover:bg-muted'
                        : 'border-danger bg-danger-soft text-danger',
                    )}
                  >
                    <span className="truncate">{i.name}</span>
                    {i.isAvailable ? null : <span className="text-body">86</span>}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </ModalContent>
    </Modal>
  );
}

function BoardScreen({ onUnpaired }: { onUnpaired: () => void }) {
  const internet = useOnline();
  const link = useRelayLink(relayLink);
  // On a Relay only the Relay matters: the browser says "offline" on the venue PC itself when its Wi-Fi is off.
  const online = link.onRelay || internet;
  const relayDown = link.onRelay && !link.reachable;
  const now = useNow();
  const [board, setBoard] = useState<KitchenBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<StationFilter>(chosenStation.get);
  const choose = (station: StationFilter) => {
    chosenStation.set(station);
    setFilter(station);
  };
  const [bumping, setBumping] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [eightySix, setEightySix] = useState(false);
  const [boardRef, columns] = useColumns();
  /** Bumps still on their way to the server: Recall waits for them, or it recalls an older ticket. */
  const pendingBumps = useRef(new Set<Promise<unknown>>());

  const load = useCallback(async () => {
    try {
      setBoard(await api.board());
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        deviceToken.clear(); // revoked in HQ
        onUnpaired();
        return;
      }
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  }, [onUnpaired]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const id = setInterval(() => void load(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [load]);

  const bump = async (ticket: KitchenTicket) => {
    setBumping((s) => new Set(s).add(ticket.id));
    // Take it off the board straight away; the next poll corrects any failure.
    setBoard((b) => b && { ...b, tickets: b.tickets.filter((t) => t.id !== ticket.id) });
    const request = api.bump(ticket.id);
    pendingBumps.current.add(request);
    try {
      await request;
      setNotice(null);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : 'Could not bump the ticket');
    } finally {
      pendingBumps.current.delete(request);
      setBumping((s) => {
        const next = new Set(s);
        next.delete(ticket.id);
        return next;
      });
      void load();
    }
  };

  const recall = async () => {
    await Promise.allSettled([...pendingBumps.current]);
    try {
      const t = await api.recall();
      setNotice(`Recalled ${ticketTitle(t)}`);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : 'Could not recall');
    }
    void load();
  };

  if (!board) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-3 text-foreground">
        {error ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <p role="alert" className="text-title-sm text-danger">
              {error}
            </p>
            <div className="flex gap-1">
              <Button variant="secondary" size="lg" onClick={() => void load()}>
                Try again
              </Button>
              <Button
                variant="outline"
                size="lg"
                onClick={() => {
                  deviceToken.clear();
                  onUnpaired();
                }}
              >
                Pair again
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-title-sm text-muted-foreground">Loading the kitchen board…</p>
        )}
      </main>
    );
  }

  const chips = stationChips(board);
  const active = chips.some((c) => c.value === filter) ? filter : 'all';
  const visible = filterTickets(board.tickets, active);
  const packed = packColumns(visible, columns);
  const unseen = unseenWithoutStation(board.tickets, active);

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b bg-surface px-2">
        <div className="flex min-w-0 shrink-0 items-center gap-1">
          <BrandMark />
          <div className="min-w-0">
            <h1 className="text-title font-bold leading-none">Kitchen</h1>
            <p className="truncate text-body text-muted-foreground">{board.location.name}</p>
          </div>
        </div>
        <nav aria-label="Stations" className="flex min-w-0 flex-1 gap-1 overflow-x-auto pl-2">
          {chips.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-pressed={active === c.value}
              onClick={() => choose(c.value)}
              className={cn(
                'flex h-7 shrink-0 items-center gap-0.75 rounded-lg px-2 text-title-sm font-semibold transition-colors',
                active === c.value
                  ? 'bg-primary text-on-primary'
                  : 'bg-muted text-foreground hover:bg-muted/80',
              )}
            >
              {c.label}
              <span className={active === c.value ? 'opacity-80' : 'text-muted-foreground'}>
                {c.count}
              </span>
            </button>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <ul
            aria-label="Timer colours"
            className="flex items-center gap-1.5 text-body-lg text-muted-foreground"
          >
            <li className="flex items-center gap-0.5">
              <span className="size-1.5 rounded-sm bg-warning" aria-hidden /> 10 min
            </li>
            <li className="flex items-center gap-0.5">
              <span className="size-1.5 rounded-sm bg-danger" aria-hidden /> 15 min
            </li>
          </ul>
          <ConnectionStatus
            state={relayDown ? 'relay-offline' : online && !error ? 'online' : 'offline'}
            size="lg"
          />
          <time className="text-amount-lg font-bold tabular-nums">{clock(now)}</time>
        </div>
      </header>

      {unseen > 0 ? (
        <button
          type="button"
          onClick={() => choose('none')}
          className="flex h-7 shrink-0 items-center justify-between gap-2 bg-warning-soft px-2 text-left text-title-sm font-semibold text-warning"
        >
          <span role="status">
            {unseen === 1
              ? '1 ticket without a station is waiting'
              : `${unseen} tickets without a station are waiting`}
          </span>
          <span>Show</span>
        </button>
      ) : null}

      <main ref={boardRef} className="min-h-0 flex-1 overflow-auto p-2">
        {visible.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
            <p className="text-title font-semibold">All caught up</p>
            <p className="text-body-lg text-muted-foreground">
              New tickets appear here as soon as a terminal sends them.
            </p>
          </div>
        ) : (
          <div
            className="grid items-start gap-2"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {packed.map((col, i) => (
              <div key={i} className="flex flex-col gap-2">
                {col.map((t) => (
                  <TicketCard
                    key={t.id}
                    ticket={t}
                    courseNames={board.courseNames}
                    now={now}
                    busy={bumping.has(t.id)}
                    onBump={() => void bump(t)}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
      </main>

      <footer className="flex h-9 shrink-0 items-center gap-2 border-t bg-surface px-2">
        <p className="min-w-0 flex-1 truncate text-body-lg text-muted-foreground" role="status">
          {notice ?? error ?? summary(board, now)}
        </p>
        <Button variant="secondary" size="lg" onClick={() => void recall()}>
          <RotateCcw className="size-2.5" aria-hidden /> Recall last bumped
        </Button>
        <Button
          size="lg"
          className="bg-danger-soft text-danger hover:bg-danger-soft/80"
          onClick={() => setEightySix(true)}
        >
          <X className="size-2.5" aria-hidden /> 86 an item
        </Button>
      </footer>
      <EightySixDialog open={eightySix} onOpenChange={setEightySix} />
    </div>
  );
}

/** The screen cannot reach its Relay: bumps and 86s stop until it answers again. */
function RelayOffline() {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="relay-offline-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-3 backdrop-blur-sm"
    >
      <Card className="flex w-full max-w-70 flex-col items-center gap-2 p-4 text-center">
        <span className="flex size-8 items-center justify-center rounded-full bg-danger-soft text-danger">
          <ServerOff className="size-4" aria-hidden />
        </span>
        <h1 id="relay-offline-title" className="text-display font-semibold">
          Relay offline
        </h1>
        <p className="text-body-lg text-muted-foreground">
          This screen can't reach the Relay on the venue PC, so new tickets won't show. Check that
          the venue PC is on and connected to the network. This closes by itself when the Relay is
          back.
        </p>
      </Card>
    </div>
  );
}

export function App() {
  const [ready, setReady] = useState(false);
  const [paired, setPaired] = useState(() => deviceToken.get() !== null);
  const link = useRelayLink(relayLink);
  const unpair = useCallback(() => setPaired(false), []);
  useEffect(() => {
    void (async () => {
      await relayLink.detect();
      // Opened from the Relay console's QR code: /kds/?pair=123456 pairs this screen.
      const url = new URL(window.location.href);
      const code = url.searchParams.get('pair');
      if (code) {
        url.searchParams.delete('pair');
        window.history.replaceState(null, '', url);
        if (/^\d{6}$/.test(code)) {
          try {
            deviceToken.set((await api.pair(code)).deviceToken);
            setPaired(true);
          } catch {
            // A used or expired code: the pairing screen lets them type a new one.
          }
        }
      }
      setReady(true);
    })();
  }, []);
  if (!ready) return null;
  return (
    <>
      {paired ? (
        <BoardScreen onUnpaired={unpair} />
      ) : (
        <PairScreen onRelay={link.onRelay} onPaired={() => setPaired(true)} />
      )}
      {link.onRelay && !link.reachable ? <RelayOffline /> : null}
    </>
  );
}
