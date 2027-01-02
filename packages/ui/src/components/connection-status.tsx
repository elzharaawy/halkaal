import { RefreshCw, ServerOff, Wifi, WifiOff } from 'lucide-react';
import { cn } from '../lib/cn';

/**
 * `offline`: no internet, the venue keeps working through the Relay. `relay-offline`: this tablet cannot
 * reach the Relay, so it cannot take changes (plan decision: no cloud fallback yet).
 */
export type ConnectionState = 'online' | 'offline' | 'syncing' | 'relay-offline';

export interface ConnectionStatusProps {
  state: ConnectionState;
  /** Changes waiting to sync, shown as "Syncing 12". */
  pending?: number;
  /** `bar`: the new top bars of terminal and kitchen (docs/design/15). */
  size?: 'md' | 'bar' | 'lg';
  className?: string;
}

const look = {
  online: { tone: 'bg-success-soft text-success', Icon: Wifi },
  offline: { tone: 'bg-warning-soft text-warning', Icon: WifiOff },
  syncing: { tone: 'bg-info-soft text-info', Icon: RefreshCw },
  'relay-offline': { tone: 'bg-danger-soft text-danger', Icon: ServerOff },
} as const;

/**
 * Always visible on floor devices. Offline is a normal working state, not an error, so it is
 * amber, never red (design: "Connection status"). Relay offline stops the tablet, so it is red.
 */
export function ConnectionStatus({
  state,
  pending = 0,
  size = 'md',
  className,
}: ConnectionStatusProps) {
  const { tone, Icon } = look[state];
  const label =
    state === 'online'
      ? 'Online'
      : state === 'offline'
        ? 'Offline · working locally'
        : state === 'relay-offline'
          ? 'Relay offline'
          : `Syncing ${pending}`;
  return (
    <span
      role="status"
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full font-semibold',
        size === 'lg'
          ? 'h-6 px-2 text-title-sm [&_svg]:size-2.5'
          : size === 'bar'
            ? 'h-5 px-2 text-body [&_svg]:size-2.25'
            : 'h-4 px-1.5 text-body-sm',
        tone,
        className,
      )}
    >
      <Icon aria-hidden className="size-2" />
      {label}
    </span>
  );
}
