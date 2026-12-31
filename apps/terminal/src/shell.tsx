import type { PairedDevice, StaffListItem } from '@tably/domain';
import { Avatar, BrandMark, Button, ConnectionStatus, type ConnectionState } from '@tably/ui';
import { BellRing, Lock, ServerOff } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { RefusedApprovals } from './approval-alerts';
import { KitchenBars } from './kitchen-alerts';
import { dismissFailed, useQueue } from './offline';
import { useOnlineOrders, useTableOrders, waiting } from './online-feed';
import { formatMoney } from './selection';

export interface Staff {
  membershipId: string;
  displayName: string;
  canTakePayments: boolean;
  canVoid: boolean;
  /** Any discount without a manager's PIN. */
  canDiscount: boolean;
  /** May put a bill on an account that is on hold or over its limit without a manager's PIN. */
  canCredit: boolean;
  canRefund: boolean;
  /** Cash out and closing outside the tolerance without a manager's PIN. */
  canManageShifts: boolean;
  /** Another waiter's bill, where the venue protects them, without a manager's PIN. */
  canChangeOthers: boolean;
  canSeeCashier: boolean;
  /** May say whether a payment a waiter took is right. */
  canCheckPayments: boolean;
  locationId: string;
}

interface Shell {
  device: PairedDevice['device'] | null;
  online: boolean;
  /** Served by a Relay that does not answer: changes are blocked until it is back. */
  relayDown: boolean;
  /** Changes waiting in the local outbox. */
  pending: number;
  me: Staff | null;
  /** Who can sign in here; managers among them approve voids and refunds. */
  staff: StaffListItem[];
  signOut: () => void;
}

export const ShellContext = createContext<Shell>({
  device: null,
  online: true,
  relayDown: false,
  pending: 0,
  me: null,
  staff: [],
  signOut: () => {},
});

/** An order made offline has no number until the Relay numbers it. */
export const orderRef = (n: number) => (n > 0 ? `#${n}` : 'not numbered yet');

/** "Priya Shah" → "Priya S." as on the design's user chip. */
export const shortName = (name: string) => {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : (first ?? name);
};

/**
 * What the staff need to know about the link: working offline (orders are kept on this tablet, money waits),
 * changes on their way, and changes the Relay refused (each stays until it is read and dismissed).
 */
function OfflineNotice() {
  const { relayDown, me } = useContext(ShellContext);
  const { pending, failed } = useQueue();
  if (!me) return null;
  return (
    <>
      {relayDown ? (
        <div
          role="status"
          className="flex items-center gap-1.5 bg-warning-soft px-2 py-1.5 text-body-lg text-foreground"
        >
          <ServerOff className="size-2.5 shrink-0 text-warning" aria-hidden />
          <span>
            <strong>Working offline.</strong> The Relay can’t be reached. Orders, clock-ins and cash
            in or out are kept on this tablet
            {pending > 0 ? ` (${pending} change${pending === 1 ? '' : 's'} waiting)` : ''} and sent
            when it is back. Payments, refunds, voids and counting the drawer need the Relay.
          </span>
        </div>
      ) : pending > 0 ? (
        <div role="status" className="bg-info-soft px-2 py-1.5 text-body-lg text-foreground">
          Sending {pending} change{pending === 1 ? '' : 's'} to the Relay…
        </div>
      ) : null}
      {failed.map((f) => (
        <div
          key={f.id}
          role="alert"
          className="flex items-center gap-1.5 bg-danger-soft px-2 py-1.5 text-body-lg text-foreground"
        >
          <span className="min-w-0 flex-1">
            <strong>Not saved:</strong> {f.label}. {f.error}
          </span>
          <Button size="sm" variant="outline" onClick={() => void dismissFailed(f.id)}>
            Dismiss
          </Button>
        </div>
      ))}
    </>
  );
}

/**
 * The alert on every screen while an online order waits (pay at pickup): who, when, how long is left to accept it,
 * and a button to the online orders screen. The terminal chimes as well (`useOnlineFeed`).
 */
export function OnlineAlert() {
  const { feed, open, showing } = useOnlineOrders();
  const { me } = useContext(ShellContext);
  const pending = waiting(feed.list?.orders ?? []);
  if (!me || showing || pending.length === 0) return null;
  const first =
    feed.latest && pending.some((o) => o.id === feed.latest!.id) ? feed.latest : pending[0]!;
  return (
    <div
      role="alert"
      className="flex items-center gap-1.5 bg-primary px-2 py-1.5 text-body-lg text-on-primary"
    >
      <BellRing className="size-3 shrink-0 animate-pulse" aria-hidden />
      <span className="min-w-0 flex-1">
        <strong>
          {pending.length === 1 ? 'New online order' : `${pending.length} online orders waiting`}
        </strong>
        {` · ${first.guestName}, pickup ${timeOf(first.pickupAt)} · ${formatMoney(first.totalMinor)}`}
      </span>
      <Button size="lg" variant="outline" className="bg-surface text-foreground" onClick={open}>
        Review
      </Button>
    </div>
  );
}

/** The same for an order from a table: which table, how much, and a button to answer it. */
export function TableAlert() {
  const { feed, open, showing } = useTableOrders();
  const { me } = useContext(ShellContext);
  const pending = waiting(feed.list?.requests ?? []);
  if (!me || showing || pending.length === 0) return null;
  return (
    <div
      role="alert"
      className="flex items-center gap-1.5 bg-primary px-2 py-1.5 text-body-lg text-on-primary"
    >
      <BellRing className="size-3 shrink-0 animate-pulse" aria-hidden />
      <span className="min-w-0 flex-1">
        <strong>
          {pending.length === 1 ? 'Order from a table' : `${pending.length} tables sent an order`}
        </strong>
        {` · ${pending
          .slice(0, 3)
          .map((r) => `Table ${r.tableName}, ${formatMoney(r.totalMinor)}`)
          .join(' · ')}`}
      </span>
      <Button size="lg" variant="outline" className="bg-surface text-foreground" onClick={open}>
        Answer
      </Button>
    </div>
  );
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

/**
 * The 72px terminal top bar (design: terminal-01..04): brand, business and location, a screen
 * specific middle (device name, floor areas, "Ordering"), connection status and the user chip.
 */
export function TopBar({ children }: { children?: ReactNode }) {
  const { device, online, relayDown, pending, me, signOut } = useContext(ShellContext);
  const state: ConnectionState = relayDown
    ? 'relay-offline'
    : !online
      ? 'offline'
      : pending > 0
        ? 'syncing'
        : 'online';
  return (
    <>
      <header className="flex h-9 shrink-0 items-center gap-3 border-b bg-surface px-2">
        <div className="flex items-center gap-1.5">
          <BrandMark className="size-6 rounded-lg text-title" />
          <div className="leading-tight">
            <div className="text-body-lg text-muted-foreground">
              {device?.businessName ?? 'Tably'}
            </div>
            <div className="text-title-sm font-semibold">{device?.locationName ?? 'Terminal'}</div>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 items-center">{children}</div>
        <ConnectionStatus state={state} pending={pending} size="lg" />
        {me ? (
          <button
            type="button"
            onClick={signOut}
            aria-label={`Lock the terminal (${me.displayName})`}
            className="flex h-7 items-center gap-1 rounded-full border bg-surface pl-0.5 pr-2 text-title-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Avatar name={me.displayName} tone="soft" size="lg" />
            {shortName(me.displayName)}
          </button>
        ) : (
          <span className="flex h-7 items-center gap-1 rounded-full border bg-surface pl-0.5 pr-2 text-title-sm">
            <span className="flex size-6 items-center justify-center rounded-full bg-muted">
              <Lock className="size-2" aria-hidden />
            </span>
            Locked
          </span>
        )}
      </header>
      <OfflineNotice />
      <RefusedApprovals />
      <KitchenBars />
      <TableAlert />
      <OnlineAlert />
    </>
  );
}
