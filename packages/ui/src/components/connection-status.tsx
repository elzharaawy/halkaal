import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { cn } from '../lib/cn';

export type ConnectionState = 'online' | 'offline' | 'syncing';

export interface ConnectionStatusProps {
  state: ConnectionState;
  /** Changes waiting to sync, shown as "Syncing 12". */
  pending?: number;
  /** Touch size for terminal and kitchen top bars. */
  size?: 'md' | 'lg';
  className?: string;
}

const look = {
  online: { tone: 'bg-success-soft text-success', Icon: Wifi },
  offline: { tone: 'bg-warning-soft text-warning', Icon: WifiOff },
  syncing: { tone: 'bg-info-soft text-info', Icon: RefreshCw },
} as const;

/**
 * Always visible on floor devices. Offline is a normal working state, not an error, so it is
 * amber, never red (design: "Connection status").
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
        : `Syncing ${pending}`;
  return (
    <span
      role="status"
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full font-semibold',
        size === 'lg' ? 'h-6 px-2 text-title-sm [&_svg]:size-2.5' : 'h-4 px-1.5 text-body-sm',
        tone,
        className,
      )}
    >
      <Icon aria-hidden className="size-2" />
      {label}
    </span>
  );
}
