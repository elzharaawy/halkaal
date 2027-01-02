import {
  PIN_MAX_LENGTH,
  PIN_MIN_LENGTH,
  type PairedDevice,
  type StaffListItem,
} from '@tably/domain';
import {
  Avatar,
  Button,
  Card,
  cn,
  PinPad,
  StatusPill,
  unpairedBy,
  UnpairedNotice,
  useRelayLink,
} from '@tably/ui';
import { ServerOff } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, deviceToken, relayLink, session, tokenClaims } from './api';
import { CashierScreen, PaymentChecksScreen } from './cashier';
import { ClockScreen } from './clock';
import { FailedPrintsScreen } from './failed-prints';
import { HeldBillsScreen } from './held-bills';
import { LeaveScreen } from './leave';
import { drafts } from './draft';
import { FloorScreen } from './floor';
import { KitchenScreen } from './kitchen-alerts';
import { KitchenContext, useKitchenFeed, type BillAlert } from './kitchen-feed';
import { NewOrderScreen } from './new-order';
import { drawer, setActor, setAside, startReplay, sweepOrders, useQueue } from './offline';
import { AlertsContext, useApprovalAlerts } from './approval-alerts';
import { OnlineOrdersScreen } from './online';
import { OnlineContext, TableContext, useOnlineFeed, useTableFeed } from './online-feed';
import { TableOrdersScreen } from './table-orders';
import { OrderScreen } from './order-screen';
import { PaymentScreen, ReceiptScreen, SplitScreen, type BillTarget } from './payment';
import { ClosedBillsScreen, RefundScreen } from './refunds';
import { CloseShiftScreen, DrawerScreen, ShiftReportScreen } from './shift';
import { ShellContext, TopBar, type Staff, type TerminalTab } from './shell';
import { useOnline } from './use-online';

type Device = PairedDevice['device'];
const STAFF_POLL_MS = 30_000;
export type { Staff } from './shell';

/**
 * The tablet cannot reach its Relay: it stops taking changes until the Relay answers again (plan decision 2:
 * no cloud fallback yet). Covers the screen so nothing can be tapped half-way.
 */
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
          This tablet can't reach the Relay on the venue PC, so nobody can sign in right now. Once
          you are signed in, orders keep being taken here during an outage. Check that the venue PC
          is on and connected to the network.
        </p>
        <p className="text-body text-muted-foreground">
          Nothing is lost. This screen closes by itself when the Relay is back.
        </p>
      </Card>
    </div>
  );
}

/** A code becomes this tablet's pairing. What it still had from the one before is not sent under it. */
async function pairWith(code: string) {
  const paired = await api.pair(code);
  await setAside().catch(() => undefined);
  deviceToken.set(paired.deviceToken);
}

function PairScreen({ onPaired, onRelay }: { onPaired: () => void; onRelay: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const why = deviceToken.unpaired();
  const unsaved = useQueue().failed.length;
  return (
    <main className="flex min-h-0 flex-1 overflow-auto p-3">
      <Card className="m-auto flex w-full max-w-60 flex-col items-center gap-3 p-4">
        {why ? (
          <UnpairedNotice why={why} device="tablet">
            {unsaved > 0 ? (
              <p>
                {unsaved === 1 ? '1 change' : `${unsaved} changes`} on this tablet{' '}
                {unsaved === 1 ? 'was' : 'were'} not saved. Pair it again and sign in to see what{' '}
                {unsaved === 1 ? 'it is' : 'they are'}.
              </p>
            ) : null}
          </UnpairedNotice>
        ) : null}
        <div className="grid gap-1 text-center">
          <h1 className="text-display font-semibold">Pair this terminal</h1>
          <p className="text-body-lg text-muted-foreground">
            {onRelay
              ? 'On the venue PC, open the Relay console, go to Terminals and choose “Add a tablet”. Scan the QR code, or enter its 6-digit code here.'
              : 'In HQ, open Devices, choose “Pair a device” and enter the 6-digit code here.'}
          </p>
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
              await pairWith(code);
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

function SignIn({
  staff,
  notice,
  onSignedIn,
}: {
  staff: StaffListItem[];
  notice: string | null;
  onSignedIn: (s: Staff) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selected =
    staff.find((s) => s.membershipId === selectedId) ?? (staff.length === 1 ? staff[0] : null);

  const onPin = async (pin: string) => {
    if (!selected) return;
    setBusy(true);
    try {
      const token = await api.pinLogin(selected.membershipId, pin);
      session.set(token.accessToken);
      const claims = tokenClaims(token.accessToken);
      setSelectedId(null);
      setError(null);
      onSignedIn({
        membershipId: token.membershipId,
        displayName: token.displayName,
        canTakePayments: claims.perms.includes('payments:take'),
        canVoid: claims.perms.includes('orders:void'),
        canDiscount: claims.perms.includes('orders:discount'),
        canCredit: claims.perms.includes('customers:manage'),
        canRefund: claims.perms.includes('payments:refund'),
        canManageShifts: claims.perms.includes('shifts:manage'),
        canChangeOthers: claims.perms.includes('orders:change_others'),
        canSeeCashier: claims.perms.includes('shifts:cashier'),
        canCheckPayments: claims.perms.includes('payments:confirm'),
        locationId: claims.lid ?? '',
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not sign in');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-0 flex-1 overflow-auto p-3">
      <div className="m-auto flex w-full max-w-92 items-start justify-center gap-4">
        <Card className="flex max-h-[calc(100dvh-136px)] w-full max-w-41 flex-col p-2.5">
          <h1 className="px-1 pb-2 pt-1 text-title font-semibold">Who is signing in?</h1>
          {notice ? (
            <p role="status" className="mb-1 rounded-md bg-warning-soft px-1.5 py-1 text-warning">
              {notice}
            </p>
          ) : null}
          <div className="grid min-h-0 gap-0.5 overflow-auto">
            {staff.map((s) => (
              <button
                key={s.membershipId}
                type="button"
                aria-current={s.membershipId === selected?.membershipId ? 'true' : undefined}
                onClick={() => {
                  setError(null);
                  setSelectedId(s.membershipId);
                }}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-left transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  s.membershipId === selected?.membershipId ? 'bg-primary-soft' : 'hover:bg-muted',
                )}
              >
                <Avatar name={s.displayName} size="lg" className="bg-surface" />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-title-sm font-semibold">
                    {s.displayName}
                  </span>
                  <span className="block text-body-lg capitalize text-muted-foreground">
                    {s.roleName ?? s.role}
                  </span>
                </span>
                {s.onShift ? <StatusPill tone="success">On shift</StatusPill> : null}
              </button>
            ))}
            {staff.length === 0 ? (
              <p className="p-1 text-body-lg text-muted-foreground">
                No staff have a PIN for this location yet. Add them in HQ.
              </p>
            ) : null}
          </div>
        </Card>
        <Card className="flex w-full max-w-48 flex-col items-center gap-2 p-4">
          <PinPad
            // The next person's PIN never starts with what was typed for another.
            key={selected?.membershipId}
            minLength={PIN_MIN_LENGTH}
            length={PIN_MAX_LENGTH}
            label={selected ? 'Enter your PIN' : 'Choose your name first'}
            submitLabel="Sign in"
            onComplete={onPin}
            disabled={busy || !selected}
            error={error}
            className="max-w-37"
          />
          <p className="text-body-lg text-muted-foreground">
            Five wrong PINs lock it for 15 minutes; a manager can unlock it in HQ.
          </p>
        </Card>
      </div>
    </main>
  );
}

type View =
  | { name: 'floor' }
  | { name: 'order'; orderId: string }
  /** Order taking: a new order, kept on this tablet. `n`: another one each time it is opened, so it reads the draft again. */
  | { name: 'new-order'; n: number }
  | { name: 'split'; orderId: string }
  | { name: 'pay'; orderId: string; target?: BillTarget; from: 'order' | 'split' }
  | { name: 'receipt'; orderId: string; from?: 'closed' | 'order' }
  | { name: 'closed' }
  | { name: 'drawer' }
  | { name: 'cashier' }
  | { name: 'checks' }
  | { name: 'clock' }
  | { name: 'leave' }
  | { name: 'online' }
  | { name: 'tables' }
  | { name: 'kitchen' }
  | { name: 'failed-prints' }
  | { name: 'held' }
  | { name: 'close-shift'; shiftId: string }
  | { name: 'shift-report'; shiftId: string }
  | { name: 'refund'; orderId: string };

export function App() {
  const internet = useOnline();
  const link = useRelayLink(relayLink);
  // On a Relay only the Relay matters: the browser says "offline" on the venue PC itself when its Wi-Fi is off.
  const online = link.onRelay || internet;
  const relayDown = link.onRelay && !link.reachable;
  const queue = useQueue();
  const [device, setDevice] = useState<Device | null>(null);
  const [staffList, setStaffList] = useState<StaffListItem[]>([]);
  const [phase, setPhase] = useState<'loading' | 'unpaired' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [me, setMe] = useState<Staff | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>({ name: 'floor' });
  useEffect(() => setActor(me?.displayName ?? null, me?.membershipId), [me]);

  // Changes made while the Relay was out of reach go out when it answers (also after a reload).
  useEffect(() => startReplay(), []);
  useEffect(() => {
    const sweep = () => void Promise.all([drafts.sweep(), sweepOrders()]).catch(() => undefined);
    sweep();
    const timer = setInterval(sweep, 3_600_000);
    return () => clearInterval(timer);
  }, []);

  // The drawer's copy on this tablet: cash out is recorded from it while the Relay is out of reach.
  const drawerAt = me && device ? device.locationId : null;
  useEffect(() => (drawerAt ? drawer.keep(drawerAt) : undefined), [drawerAt]);

  const loadDevice = useCallback(async () => {
    if (!deviceToken.get()) {
      setPhase('unpaired');
      return;
    }
    try {
      const [d, s] = await Promise.all([api.device(), api.staff()]);
      setDevice(d);
      setStaffList(s.staff);
      setPhase('ready');
    } catch (e) {
      if (e instanceof ApiError && unpairedBy(e.status, e.code)) return; // `onLost`, below
      setLoadError(e instanceof ApiError ? e.message : 'Something went wrong');
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => {
      void (async () => {
        await relayLink.detect();
        // Opened from the Relay console's QR code: /terminal/?pair=123456 pairs this tablet.
        const url = new URL(window.location.href);
        const code = url.searchParams.get('pair');
        if (code) {
          url.searchParams.delete('pair');
          window.history.replaceState(null, '', url);
          if (/^\d{6}$/.test(code)) {
            try {
              await pairWith(code);
            } catch {
              // A used or expired code: the pairing screen lets them type a new one.
            }
          }
        }
        await loadDevice();
      })();
    }, 0);
    return () => clearTimeout(first);
  }, [loadDevice]);

  // The Relay is back after it stopped answering during start-up: load again.
  useEffect(() => {
    if (link.reachable && phase === 'error') {
      const again = setTimeout(() => void loadDevice(), 0);
      return () => clearTimeout(again);
    }
  }, [link.reachable, phase, loadDevice]);

  // Who is on shift changes while the sign-in screen stands there.
  const signedOut = phase === 'ready' && !me;
  useEffect(() => {
    if (!signedOut) return;
    const load = () =>
      void api.staff().then(
        (s) => setStaffList(s.staff),
        () => undefined, // out of reach: the list stays as it was
      );
    const first = setTimeout(load, 0);
    const timer = setInterval(load, STAFF_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [signedOut]);

  const signOut = useCallback((message: string | null = null) => {
    session.set(null);
    setMe(null);
    setView({ name: 'floor' });
    setNotice(message);
  }, []);

  useEffect(() => {
    session.onUnauthorised(() => signOut('Your session ended. Please sign in again.'));
    // Revoked in HQ, perhaps in the middle of an order: whoever is signed in is not any more.
    deviceToken.onLost((why) => {
      deviceToken.clear(why);
      signOut();
      setDevice(null);
      setPhase('unpaired');
      void setAside().catch(() => undefined);
    });
  }, [signOut]);

  const feed = useOnlineFeed(device?.locationId ?? null, !!me && !!device && !relayDown);
  const tableFeed = useTableFeed(device?.locationId ?? null, !!me && !!device && !relayDown);
  const alerts = useApprovalAlerts(
    device?.locationId ?? null,
    !!me && link.onRelay && link.reachable,
  );
  const onlineCtx = {
    feed,
    open: () => setView({ name: 'online' }),
    showing: view.name === 'online',
  };
  const kitchenFeed = useKitchenFeed(
    device?.locationId ?? null,
    device ? (me?.membershipId ?? null) : null,
    online && !relayDown,
  );
  const kitchenCtx = {
    feed: kitchenFeed,
    // Nothing on a paid bill can be changed: the list says what can still be done.
    open: (b: BillAlert) =>
      setView(b.paid ? { name: 'kitchen' } : { name: 'order', orderId: b.orderId }),
    openAll: () => setView({ name: 'kitchen' }),
    showing: view.name === 'kitchen',
  };
  const tableCtx = {
    feed: tableFeed,
    open: () => setView({ name: 'tables' }),
    showing: view.name === 'tables',
  };

  const shell = {
    device,
    online,
    relayDown,
    pending: queue.pending,
    me,
    staff: staffList,
    signOut: () => signOut(),
    go: (tab: TerminalTab) => {
      setView(tab === 'floor' ? { name: 'floor' } : { name: 'new-order', n: Date.now() });
    },
  };

  return (
    <ShellContext.Provider value={shell}>
      <OnlineContext.Provider value={onlineCtx}>
        <TableContext.Provider value={tableCtx}>
          <KitchenContext.Provider value={kitchenCtx}>
            <AlertsContext.Provider value={alerts}>
              <div className="flex h-dvh flex-col bg-background">
                {!me || !device || phase !== 'ready' ? (
                  <TopBar>
                    {device ? (
                      <span className="text-title-sm text-muted-foreground">{device.name}</span>
                    ) : null}
                  </TopBar>
                ) : null}
                {phase === 'loading' ? (
                  <p className="m-auto text-body-lg text-muted-foreground">Loading…</p>
                ) : phase === 'unpaired' ? (
                  <PairScreen
                    onRelay={link.onRelay}
                    onPaired={() => {
                      setPhase('loading');
                      void loadDevice();
                    }}
                  />
                ) : phase === 'error' ? (
                  <div className="m-auto flex flex-col items-center gap-1">
                    <p role="alert" className="text-danger">
                      {loadError}
                    </p>
                    <Button
                      onClick={() => {
                        setPhase('loading');
                        void loadDevice();
                      }}
                    >
                      Try again
                    </Button>
                  </div>
                ) : !me || !device ? (
                  <SignIn
                    staff={staffList}
                    notice={notice}
                    onSignedIn={(s) => {
                      setNotice(null);
                      setMe(s);
                    }}
                  />
                ) : view.name === 'floor' ? (
                  <FloorScreen
                    device={device}
                    me={me}
                    onOpen={(orderId) => setView({ name: 'order', orderId })}
                    onClosedBills={() => setView({ name: 'closed' })}
                    onDrawer={() => setView({ name: 'drawer' })}
                    onCashier={() => setView({ name: 'cashier' })}
                    onChecks={() => setView({ name: 'checks' })}
                    onClock={() => setView({ name: 'clock' })}
                    onOnline={() => setView({ name: 'online' })}
                    onTableOrders={() => setView({ name: 'tables' })}
                    onFailedPrints={() => setView({ name: 'failed-prints' })}
                    onHeldBills={() => setView({ name: 'held' })}
                  />
                ) : view.name === 'kitchen' ? (
                  <KitchenScreen
                    onBack={() => setView({ name: 'floor' })}
                    onOpen={(orderId) => setView({ name: 'order', orderId })}
                    onRefund={(orderId) => setView({ name: 'refund', orderId })}
                  />
                ) : view.name === 'held' ? (
                  <HeldBillsScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                    onOpen={(orderId) => setView({ name: 'order', orderId })}
                  />
                ) : view.name === 'failed-prints' ? (
                  <FailedPrintsScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                  />
                ) : view.name === 'online' ? (
                  <OnlineOrdersScreen
                    me={me}
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                    onOpenOrder={(orderId) => setView({ name: 'order', orderId })}
                  />
                ) : view.name === 'tables' ? (
                  <TableOrdersScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                  />
                ) : view.name === 'clock' ? (
                  <ClockScreen
                    me={me}
                    onLeave={() => setView({ name: 'leave' })}
                    onDone={() => setView({ name: 'floor' })}
                  />
                ) : view.name === 'leave' ? (
                  <LeaveScreen onDone={() => setView({ name: 'clock' })} />
                ) : view.name === 'order' ? (
                  <OrderScreen
                    key={view.orderId}
                    orderId={view.orderId}
                    device={device}
                    me={me}
                    onBack={() => setView({ name: 'floor' })}
                    onOpen={(orderId) => setView({ name: 'order', orderId })}
                    onPay={() => setView({ name: 'pay', orderId: view.orderId, from: 'order' })}
                    onSplit={() => setView({ name: 'split', orderId: view.orderId })}
                    onPrintBill={() =>
                      setView({ name: 'receipt', orderId: view.orderId, from: 'order' })
                    }
                  />
                ) : view.name === 'new-order' ? (
                  <NewOrderScreen
                    key={view.n}
                    device={device}
                    me={me}
                    onOpen={(orderId) => setView({ name: 'order', orderId })}
                    onDrawer={() => setView({ name: 'drawer' })}
                  />
                ) : view.name === 'split' ? (
                  <SplitScreen
                    key={view.orderId}
                    orderId={view.orderId}
                    onBack={() => setView({ name: 'order', orderId: view.orderId })}
                    onPay={(target) =>
                      setView({ name: 'pay', orderId: view.orderId, target, from: 'split' })
                    }
                    onReceipt={() => setView({ name: 'receipt', orderId: view.orderId })}
                  />
                ) : view.name === 'pay' ? (
                  <PaymentScreen
                    key={`${view.orderId}:${view.target?.label ?? ''}`}
                    orderId={view.orderId}
                    target={view.target}
                    onBack={() =>
                      setView(
                        view.from === 'split'
                          ? { name: 'split', orderId: view.orderId }
                          : { name: 'order', orderId: view.orderId },
                      )
                    }
                    onReceipt={() => setView({ name: 'receipt', orderId: view.orderId })}
                    onDone={() => setView({ name: 'floor' })}
                  />
                ) : view.name === 'cashier' ? (
                  <CashierScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                    onDrawer={() => setView({ name: 'drawer' })}
                    onOpen={(orderId) => setView({ name: 'order', orderId })}
                  />
                ) : view.name === 'checks' ? (
                  <PaymentChecksScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                  />
                ) : view.name === 'drawer' ? (
                  <DrawerScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                    onClose={(shiftId) => setView({ name: 'close-shift', shiftId })}
                    onReport={(shiftId) => setView({ name: 'shift-report', shiftId })}
                  />
                ) : view.name === 'close-shift' ? (
                  <CloseShiftScreen
                    shiftId={view.shiftId}
                    onBack={() => setView({ name: 'drawer' })}
                    onClosed={(shiftId) => setView({ name: 'shift-report', shiftId })}
                  />
                ) : view.name === 'shift-report' ? (
                  <ShiftReportScreen
                    shiftId={view.shiftId}
                    onDone={() => setView({ name: 'drawer' })}
                  />
                ) : view.name === 'closed' ? (
                  <ClosedBillsScreen
                    locationId={device.locationId}
                    onBack={() => setView({ name: 'floor' })}
                    onOpen={(orderId) => setView({ name: 'refund', orderId })}
                  />
                ) : view.name === 'refund' ? (
                  <RefundScreen
                    key={view.orderId}
                    orderId={view.orderId}
                    onBack={() => setView({ name: 'closed' })}
                    onReceipt={() =>
                      setView({ name: 'receipt', orderId: view.orderId, from: 'closed' })
                    }
                  />
                ) : (
                  <ReceiptScreen
                    orderId={view.orderId}
                    bill={view.from === 'order'}
                    onDone={() =>
                      setView(
                        view.from === 'order'
                          ? { name: 'order', orderId: view.orderId }
                          : view.from === 'closed'
                            ? { name: 'closed' }
                            : { name: 'floor' },
                      )
                    }
                  />
                )}
              </div>
              {relayDown && !me ? <RelayOffline /> : null}
            </AlertsContext.Provider>
          </KitchenContext.Provider>
        </TableContext.Provider>
      </OnlineContext.Provider>
    </ShellContext.Provider>
  );
}
