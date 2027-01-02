import {
  BrandMark,
  Button,
  Card,
  ConnectionStatus,
  PinPad,
  unpairedBy,
  UnpairedNotice,
  useRelayLink,
} from '@tably/ui';
import {
  KitchenView,
  StationChips,
  stationChips,
  useKitchen,
  type KitchenItems,
  type StationFilter,
} from '@tably/ui/kitchen';
import { LayoutGrid, ServerOff } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, chosenStation, deviceToken, relayLink } from './api';
import { clock } from './clock';
import { useOnline } from './use-online';

const items: KitchenItems = {
  load: async () => (await api.items()).items,
  save: (item, isAvailable) => api.setAvailable(item.id, isAvailable),
};

function PairScreen({ onPaired, onRelay }: { onPaired: () => void; onRelay: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const why = deviceToken.unpaired();
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-3 text-foreground">
      <Card className="flex w-full max-w-52 flex-col items-center gap-3 p-4">
        {why ? <UnpairedNotice why={why} device="screen" /> : null}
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

/** The kitchen's board (`@tably/ui/kitchen`, which HQ shows too) in this screen's own frame: paired, and on the venue's line. */
function BoardScreen({ onUnpaired }: { onUnpaired: () => void }) {
  const internet = useOnline();
  const link = useRelayLink(relayLink);
  // On a Relay only the Relay matters: the browser says "offline" on the venue PC itself when its Wi-Fi is off.
  const online = link.onRelay || internet;
  const relayDown = link.onRelay && !link.reachable;
  const kitchen = useKitchen(api);
  const { board, error } = kitchen;
  const lost = error instanceof ApiError ? unpairedBy(error.status, error.code) : null;
  useEffect(() => {
    if (!lost) return;
    deviceToken.clear(lost); // revoked in HQ
    onUnpaired();
  }, [lost, onUnpaired]);
  /** Null: the start page. A screen that chose a station before opens on it. */
  const [station, setStation] = useState<StationFilter | null>(chosenStation.get);
  const choose = (to: StationFilter) => {
    chosenStation.set(to);
    setStation(to);
  };

  if (!board) {
    if (relayDown) return <RelayOffline />;
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-3 text-foreground">
        {error ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <p role="alert" className="text-title-sm text-danger">
              {kitchen.says(error) ?? 'Something went wrong'}
            </p>
            <div className="flex gap-1">
              <Button variant="secondary" size="lg" onClick={() => void kitchen.reload()}>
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

  const noAnswer = error instanceof ApiError && error.status === 0;
  const cutOff = relayDown
    ? 'This screen can’t reach the Relay on the venue PC. This is the board as it last was; you can tap again when the Relay is back.'
    : !online || noAnswer
      ? 'No connection. This is the board as it last was; you can tap again when the connection is back.'
      : null;
  const chips = stationChips(board, station ?? undefined);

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
        {station === null ? (
          <div className="hidden flex-1 lg:block" />
        ) : (
          <div className="order-last flex w-full min-w-0 items-center gap-1 lg:order-none lg:ml-2 lg:w-auto lg:flex-1">
            <Button
              variant="secondary"
              size="touch"
              aria-label="Back to the start page"
              className="border"
              onClick={() => setStation(null)}
            >
              <LayoutGrid aria-hidden /> Stations
            </Button>
            <StationChips
              chips={chips}
              open={chips.find((c) => c.value === station)?.value ?? 'all'}
              onOpen={choose}
            />
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <ConnectionStatus
            state={relayDown ? 'relay-offline' : online && !error ? 'online' : 'offline'}
            size="bar"
          />
          <time className="text-[28px]/[32px] font-semibold tabular-nums">
            {clock(kitchen.now, board.location.timezone)}
          </time>
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        <KitchenView
          kitchen={kitchen}
          station={station}
          onStation={choose}
          frame="screen"
          cutOff={cutOff}
          items={items}
        />
      </main>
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
