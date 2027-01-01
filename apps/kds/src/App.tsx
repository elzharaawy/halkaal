import {
  type CantMake,
  type KitchenBoard,
  type KitchenItem,
  type KitchenLine,
  type KitchenStep,
  type KitchenTicket,
} from '@tably/domain';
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
import { LayoutGrid, RotateCcw, ServerOff, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, chosenStation, deviceToken, relayLink } from './api';
import {
  arrived,
  filterTickets,
  laneSteps,
  onScreen,
  stationChips,
  summary,
  ticketTitle,
  unseenWithoutStation,
  withoutTicket,
  withSteps,
  withTicket,
  type Lane,
  type StationFilter,
} from './board';
import { CantMakeDialog } from './cant-make';
import { Lanes } from './lanes';
import { StartPage } from './start-page';
import { useOnline } from './use-online';

const POLL_MS = 5_000;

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
  /** The last read found no server at all. */
  const [lost, setLost] = useState(false);
  /** Null: the start page. A screen that chose a station before opens on it. */
  const [filter, setFilter] = useState<StationFilter | null>(chosenStation.get);
  const choose = (station: StationFilter) => {
    chosenStation.set(station);
    setFilter(station);
  };
  const [notice, setNotice] = useState<string | null>(null);
  const [eightySix, setEightySix] = useState(false);
  const [cantMake, setCantMake] = useState<{ ticket: KitchenTicket; line: KitchenLine } | null>(
    null,
  );
  /** Changes go one after another, as they were tapped. `count` goes up with each one sent and answered. */
  const changes = useRef({ last: Promise.resolve() as Promise<unknown>, waiting: 0, count: 0 });

  const load = useCallback(async () => {
    const { count } = changes.current;
    try {
      const fresh = arrived(await api.board());
      setLost(false);
      setError(null);
      // A change was tapped meanwhile: this is the board from before it, and the change reads it again.
      if (changes.current.waiting === 0 && changes.current.count === count) setBoard(fresh);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        deviceToken.clear(); // revoked in HQ
        onUnpaired();
        return;
      }
      setLost(e instanceof ApiError && e.status === 0);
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

  /** The board shows a change at once (`soon`), then what the server made of it. */
  const change = async (
    request: () => Promise<KitchenTicket>,
    failed: string,
    soon?: (b: KitchenBoard) => KitchenBoard,
  ): Promise<KitchenTicket | null> => {
    const c = changes.current;
    c.waiting += 1;
    c.count += 1;
    if (soon) setBoard((b) => b && soon(b));
    const sent = c.last.then(request);
    c.last = sent.catch(() => undefined);
    try {
      const ticket = await sent;
      // More taps are on their way: the board already shows them, this answer does not know them.
      if (c.waiting === 1) setBoard((b) => b && withTicket(b, ticket));
      setNotice(null);
      return ticket;
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : failed);
      return null;
    } finally {
      c.waiting -= 1;
      c.count += 1;
      if (c.waiting === 0) void load();
    }
  };

  const bump = (ticket: KitchenTicket) =>
    void change(
      () => api.bump(ticket.id),
      'Could not bump the ticket',
      (b) => withoutTicket(b, ticket.id),
    );
  /** The big button of a lane: start all of it, finish what is left, or take it off the screen. */
  const act = (ticket: KitchenTicket, lane: Lane) => {
    if (lane === 'finish') return bump(ticket);
    const steps = laneSteps(ticket, lane === 'start' ? 'preparing' : 'ready');
    void change(
      () => api.steps(ticket.id, steps),
      'Could not save that',
      (b) => withSteps(b, steps, new Date().toISOString()),
    );
  };
  const step = (ticket: KitchenTicket, line: KitchenLine, to: KitchenStep) =>
    void change(
      () => api.step(ticket.id, line.id, to),
      'Could not save that',
      (b) => withSteps(b, [{ lineId: line.id, ...to }], new Date().toISOString()),
    );
  const ask = (ticket: KitchenTicket, line: KitchenLine, body: CantMake) =>
    void change(() => api.cantMake(ticket.id, line.id, body), 'Could not tell the waiter');
  const canMake = (ticket: KitchenTicket, line: KitchenLine, askId: string) =>
    void change(() => api.canMake(ticket.id, line.id, askId), 'Could not save that');

  const recall = async () => {
    const ticket = await change(api.recall, 'Could not recall');
    if (ticket) setNotice(`Recalled ${ticketTitle(ticket)}`);
  };

  if (!board) {
    if (relayDown) return <RelayOffline />;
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

  const cutOff = relayDown
    ? 'This screen can’t reach the Relay on the venue PC. This is the board as it last was; you can tap again when the Relay is back.'
    : !online || lost
      ? 'No connection. This is the board as it last was; you can tap again when the connection is back.'
      : null;
  const chips = stationChips(board, filter ?? undefined);
  const chosen = filter !== null ? chips.find((c) => c.value === filter) : undefined;
  const active = chosen?.value ?? 'all';
  const all = onScreen(board);
  const visible = filterTickets(all, active);
  const unseen = unseenWithoutStation(all, active);
  const { open, today, over } = summary(board, now);

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-surface px-2 py-1 lg:flex-nowrap lg:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 lg:flex-none">
          <BrandMark className="size-5.5 rounded-xl text-title" />
          <div className="min-w-0">
            <p className="truncate text-title-sm font-semibold">Kitchen display</p>
            <p className="truncate text-caption text-muted-foreground">
              {board.location.businessName} · {board.location.name}
            </p>
          </div>
        </div>
        {filter === null ? (
          <div className="hidden flex-1 lg:block" />
        ) : (
          <div className="order-last flex w-full min-w-0 items-center gap-1 lg:order-none lg:ml-2 lg:w-auto lg:flex-1">
            <Button
              variant="secondary"
              size="touch"
              aria-label="Back to the start page"
              className="border"
              onClick={() => setFilter(null)}
            >
              <LayoutGrid aria-hidden /> Stations
            </Button>
            <nav
              aria-label="Stations"
              className="flex min-w-0 flex-1 gap-1 overflow-x-auto p-0.5 [scrollbar-width:none]"
            >
              {chips.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  aria-pressed={active === c.value}
                  onClick={() => choose(c.value)}
                  className={cn(
                    'flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-body font-medium transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                    active === c.value
                      ? 'bg-primary text-on-primary'
                      : 'bg-muted text-foreground hover:bg-border',
                  )}
                >
                  {c.label}
                  <span className={active === c.value ? undefined : 'text-muted-foreground'}>
                    {c.count}
                  </span>
                </button>
              ))}
            </nav>
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <ConnectionStatus
            state={relayDown ? 'relay-offline' : online && !error ? 'online' : 'offline'}
            size="bar"
          />
          <time className="text-[28px]/[32px] font-semibold tabular-nums">{clock(now)}</time>
        </div>
      </header>

      {cutOff ? (
        <p
          role="alert"
          className="shrink-0 bg-danger-soft px-2 py-1 text-body-lg font-semibold text-danger lg:px-4"
        >
          {cutOff}
        </p>
      ) : null}
      {filter !== null && unseen > 0 ? (
        <button
          type="button"
          onClick={() => choose('none')}
          className="flex h-6 shrink-0 items-center justify-between gap-2 bg-warning-soft px-2 text-left text-body-lg font-semibold text-warning lg:px-4"
        >
          <span role="status">
            {unseen === 1
              ? '1 ticket without a station is waiting'
              : `${unseen} tickets without a station are waiting`}
          </span>
          <span>Show</span>
        </button>
      ) : null}

      {filter === null ? (
        <StartPage board={board} now={now} onOpen={choose} />
      ) : (
        <main className="flex min-h-0 flex-1 flex-col gap-3 px-2 pt-3 lg:px-4 [@media(max-height:820px)]:gap-1 [@media(max-height:820px)]:pt-1.5">
          <div className="flex flex-col gap-0.5">
            <h1 className="truncate text-[32px]/[40px] font-bold [@media(max-height:820px)]:text-display">
              {active === 'all' ? 'All stations' : chosen?.label}
            </h1>
            <p className="text-body text-muted-foreground [@media(max-height:820px)]:hidden">
              Track open tickets and bump orders when they’re ready.
            </p>
          </div>
          <Lanes
            shown={visible}
            courseNames={board.courseNames}
            now={now}
            cutOff={cutOff !== null}
            onAction={act}
            itemActions={(t) => ({
              onStep: (line, to) => step(t, line, to),
              onCantMake: (line) => setCantMake({ ticket: t, line }),
              onCanMake: (line, askId) => canMake(t, line, askId),
            })}
          />
        </main>
      )}

      <footer className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t bg-surface px-2 py-1 lg:px-4">
        <p
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-body text-muted-foreground"
          role="status"
        >
          {(notice ?? error) ? (
            <span className="text-body-lg text-foreground">{notice ?? error}</span>
          ) : (
            <>
              <span className="font-semibold text-foreground">{open}</span>
              <span>{today}</span>
              {over > 0 ? (
                <span className="flex h-4 items-center rounded-md bg-danger-soft px-1 text-caption text-danger">
                  {over} over target
                </span>
              ) : null}
            </>
          )}
        </p>
        <div className="flex gap-1.5">
          <Button
            variant="secondary"
            size="touch"
            className="border"
            disabled={cutOff !== null}
            onClick={() => void recall()}
          >
            <RotateCcw aria-hidden /> Recall last bumped
          </Button>
          <Button
            size="touch"
            disabled={cutOff !== null}
            className="bg-danger-soft text-danger hover:bg-danger-soft/80"
            onClick={() => setEightySix(true)}
          >
            <X aria-hidden /> 86 an item
          </Button>
        </div>
      </footer>
      <EightySixDialog open={eightySix} onOpenChange={setEightySix} />
      <CantMakeDialog
        item={cantMake}
        cutOff={cutOff !== null}
        onClose={() => setCantMake(null)}
        onAsk={ask}
      />
    </div>
  );
}

/** The screen was started, or is to be paired, while its Relay cannot be reached: there is no board to show yet. */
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
        <>
          <PairScreen onRelay={link.onRelay} onPaired={() => setPaired(true)} />
          {link.onRelay && !link.reachable ? <RelayOffline /> : null}
        </>
      )}
    </>
  );
}
