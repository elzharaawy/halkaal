import type { PairedDevice, StaffListItem } from '@tably/domain';
import { Avatar, BrandMark, ConnectionStatus, type ConnectionState } from '@tably/ui';
import { Lock } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';

export interface Staff {
  membershipId: string;
  displayName: string;
  canVoid: boolean;
  canRefund: boolean;
  /** Cash out and closing outside the tolerance without a manager's PIN. */
  canManageShifts: boolean;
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

/** "Priya Shah" → "Priya S." as on the design's user chip. */
export const shortName = (name: string) => {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : (first ?? name);
};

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
  );
}
