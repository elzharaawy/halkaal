import type { PairedDevice, StaffListItem } from '@tably/domain';
import { Avatar, BrandMark, Button, cn, ConnectionStatus, type ConnectionState } from '@tably/ui';
import { BellRing, LayoutGrid, Lock, ReceiptText, ServerOff } from 'lucide-react';
import { createContext, useContext, useState, type KeyboardEvent, type ReactNode } from 'react';
import { RefusedApprovals } from './approval-alerts';
import { KitchenBars } from './kitchen-alerts';
import { draftKey } from './draft';
import { dismissFailed, openAgain, useQueue } from './offline';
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
  /** To the floor plan, or to a new order. */
  go: (tab: TerminalTab) => void;
}

export const ShellContext = createContext<Shell>({
  device: null,
  online: true,
  relayDown: false,
  pending: 0,
  me: null,
  staff: [],
  signOut: () => {},
  go: () => {},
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
  const { relayDown, me, go, device } = useContext(ShellContext);
  const { pending, failed } = useQueue();
  const [blocked, setBlocked] = useState<string | null>(null);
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
            {blocked === f.id ? ' Place or clear the order you are taking first.' : ''}
          </span>
          {f.again && device ? (
            <Button
              size="touch"
              variant="outline"
              onClick={() =>
                void openAgain(f.id, draftKey(device.locationId, me.membershipId)).then((done) =>
                  done ? go('order') : setBlocked(f.id),
                )
              }
            >
              Open again
            </Button>
          ) : null}
          <Button size="touch" variant="outline" onClick={() => void dismissFailed(f.id)}>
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

const TABS = [
  { tab: 'floor', label: 'Floor plan', Icon: LayoutGrid },
  { tab: 'order', label: 'Order taking', Icon: ReceiptText },
] as const;
export type TerminalTab = (typeof TABS)[number]['tab'];

/** The two halves of the terminal: where the tables are, and taking an order. */
function Tabs({ tab }: { tab: TerminalTab }) {
  const { go } = useContext(ShellContext);
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    go(tab === 'order' ? 'floor' : 'order');
  };
  return (
    <div
      role="tablist"
      aria-label="Terminal"
      onKeyDown={key}
      className="flex shrink-0 gap-1 rounded-xl bg-muted p-0.5"
    >
      {TABS.map(({ tab: t, label, Icon }) => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={t === tab}
          tabIndex={t === tab ? 0 : -1}
          onClick={() => go(t)}
          className={cn(
            'flex h-6 items-center gap-1 rounded-lg border border-transparent px-2 text-body font-medium whitespace-nowrap transition-colors max-lg:px-1.5',
            'hover:bg-surface/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
            'aria-selected:border-border aria-selected:bg-surface aria-selected:text-primary aria-selected:shadow-sm',
          )}
        >
          <Icon className="size-3 max-lg:hidden" aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * The 80px terminal top bar (docs/design/15 kitchen and terminal): brand, business and location, then the tabs on the floor
 * and order screens (`tab`) or what the screen puts there (its title, a way back), the connection and who is signed in.
 */
export function TopBar({ tab, children }: { tab?: TerminalTab; children?: ReactNode }) {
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
      <header className="flex h-10 shrink-0 items-center gap-2 border-b bg-surface px-4 max-lg:gap-1.5 max-lg:px-2">
        <div className={cn('flex min-w-0 items-center gap-1.5', tab && 'xl:mr-6')}>
          <BrandMark className="size-5.5 shrink-0 rounded-lg text-title" />
          <div className="min-w-0">
            <div className="truncate text-title-sm leading-[26px] font-semibold">
              {device?.businessName ?? 'Tably'}
            </div>
            <div className="truncate text-caption text-muted-foreground">
              {device?.locationName ?? 'Terminal'}
            </div>
          </div>
          <span className="flex h-3 shrink-0 items-center self-center rounded-md bg-primary-soft px-1 text-caption text-primary max-xl:hidden">
            Terminal
          </span>
        </div>
        {tab && me ? <Tabs tab={tab} /> : null}
        <div className="flex min-w-0 flex-1 items-center">{children}</div>
        <ConnectionStatus state={state} pending={pending} size="bar" className="shrink-0" />
        {me ? (
          <button
            type="button"
            onClick={signOut}
            aria-label={`Lock the terminal (${me.displayName})`}
            className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-background pr-1.5 pl-1 text-body font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-lg:pr-1"
          >
            <Avatar name={me.displayName} tone="soft" size="md" />
            <span className="max-lg:hidden">{shortName(me.displayName)}</span>
          </button>
        ) : (
          <span className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-background pr-1.5 pl-1 text-body font-medium">
            <span className="flex size-4 items-center justify-center rounded-full bg-muted">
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
