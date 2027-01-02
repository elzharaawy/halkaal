import type { RelayLocationStatus, RelaySyncState } from '@tably/domain';
import { sidebarRailItemClass, StatusPill, Tooltip, UnreadDot, cn } from '@tably/ui';
import { Cloud, CloudOff, Server, TriangleAlert } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Link, useFetcher } from 'react-router';
import type { Clock } from '../lib/clock';
import { useClockOf } from './location-clock';

type Tone = 'success' | 'warning' | 'danger' | 'neutral';

export const RELAY_STATE: Record<RelaySyncState, { label: string; tone: Tone }> = {
  synced: { label: 'Synced', tone: 'success' },
  pending: { label: 'Pending sync', tone: 'warning' },
  offline: { label: 'Offline', tone: 'neutral' },
  attention: { label: 'Needs attention', tone: 'danger' },
};

/** "12s ago", "4m ago", "2h ago", or the day. */
export function ago(iso: string, now: number, clock: Clock): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return clock.day(iso);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The second line of the card, as in the design: "4 tablets · last sync 12s ago". */
export function relayDetail(r: RelayLocationStatus, now: number, clock: Clock): string {
  switch (r.state) {
    case 'attention':
      return `${plural(r.held, 'change')} to review in Relay sync`;
    case 'offline':
      return [
        'Trading locally',
        r.queuePending ? `${r.queuePending} queued` : null,
        r.lastSeenAt ? `since ${clock.time(r.lastSeenAt)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'pending':
      return `${plural(r.tablets, 'tablet')} · uploading ${r.queuePending}`;
    default:
      return [
        plural(r.tablets, 'tablet'),
        r.kitchenScreens ? plural(r.kitchenScreens, 'kitchen screen') : null,
        r.lastSyncAt ? `last sync ${ago(r.lastSyncAt, now, clock)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
  }
}

/** The header pill: "All locations synced", or what is not. */
export function syncSummary(relays: readonly RelayLocationStatus[]): {
  label: string;
  tone: Tone;
} | null {
  if (relays.length === 0) return null;
  const by = (state: RelaySyncState) => relays.filter((r) => r.state === state);
  const name = (list: RelayLocationStatus[], what: string) =>
    list.length === 1 ? `${list[0]!.locationName} ${what}` : `${list.length} locations ${what}`;
  const attention = by('attention');
  if (attention.length) return { label: name(attention, 'needs attention'), tone: 'danger' };
  const offline = by('offline');
  if (offline.length) return { label: name(offline, 'offline'), tone: 'warning' };
  const pending = by('pending');
  if (pending.length) return { label: name(pending, 'syncing'), tone: 'warning' };
  return { label: relays.length === 1 ? 'Synced' : 'All locations synced', tone: 'success' };
}

/** Keep the Relay states fresh without reloading the page (every 15 s, like the Relay's own check-in). */
export function useRelayStatus(initial: { relays: RelayLocationStatus[]; now: number }) {
  const fetcher = useFetcher<{ relays: RelayLocationStatus[]; now: number }>({
    key: 'relay-status',
  });
  const { load } = fetcher;
  useEffect(() => {
    const t = setInterval(() => void load('/relay-status'), 15_000);
    return () => clearInterval(t);
  }, [load]);
  return fetcher.data ?? initial;
}

/** The same states where the layout already keeps them fresh. */
export function useLatestRelayStatus(initial: { relays: RelayLocationStatus[]; now: number }) {
  return useFetcher<typeof initial>({ key: 'relay-status' }).data ?? initial;
}

function MaybeLink({
  to,
  children,
  className,
  title,
}: {
  to: string | null;
  children: ReactNode;
  className: string;
  title?: string;
}) {
  return to ? (
    <Link to={to} className={className} title={title}>
      {children}
    </Link>
  ) : (
    <div className={className} title={title}>
      {children}
    </div>
  );
}

/** Sidebar Relay card (design: Navigation, "Relay · Synced · 4 tablets · last sync 12s ago"). */
export function RelayCard({
  relay,
  now,
  linkTo,
}: {
  relay: RelayLocationStatus;
  now: number;
  linkTo: string | null;
}) {
  const state = RELAY_STATE[relay.state];
  const clock = useClockOf()(relay.locationId);
  return (
    <MaybeLink
      to={linkTo}
      className="flex flex-col gap-0.5 rounded-lg bg-muted p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="flex items-center gap-1">
        <Server className="size-2 shrink-0" aria-hidden />
        <span className="flex-1 font-semibold">Relay</span>
        <StatusPill tone={state.tone}>{state.label}</StatusPill>
      </span>
      <span className="truncate text-caption text-muted-foreground">
        {relayDetail(relay, now, clock)}
      </span>
    </MaybeLink>
  );
}

/** The same in the narrow sidebar: the icon with a dot in the state's colour, the words in its tooltip. */
export function RelayIcon({
  relay,
  now,
  linkTo,
}: {
  relay: RelayLocationStatus;
  now: number;
  linkTo: string | null;
}) {
  const state = RELAY_STATE[relay.state];
  const clock = useClockOf()(relay.locationId);
  const icon = (
    <>
      <Server aria-hidden />
      <UnreadDot tone={state.tone} />
      <span className="sr-only">Relay: {state.label}</span>
    </>
  );
  return (
    <Tooltip
      side="right"
      label={`Relay · ${state.label} · ${relayDetail(relay, now, clock)}`}
      className="max-w-48"
    >
      {linkTo ? (
        <Link to={linkTo} className={sidebarRailItemClass}>
          {icon}
        </Link>
      ) : (
        <span className={sidebarRailItemClass}>{icon}</span>
      )}
    </Tooltip>
  );
}

/** Header pill (design: Dashboard, "All locations synced"). Where the bar is narrow only its icon shows. */
export function SyncPill({
  relays,
  linkTo,
  labelClassName,
  className,
}: {
  relays: readonly RelayLocationStatus[];
  linkTo: string | null;
  /** When to hide the words (they stay for screen readers and as a tooltip). */
  labelClassName?: string;
  className?: string;
}) {
  const summary = syncSummary(relays);
  if (!summary) return null;
  const Icon =
    summary.tone === 'success' ? Cloud : summary.tone === 'danger' ? TriangleAlert : CloudOff;
  const tone = {
    success: 'bg-success-soft text-success',
    warning: 'bg-warning-soft text-warning',
    danger: 'bg-danger-soft text-danger',
    neutral: 'bg-muted text-muted-foreground',
  }[summary.tone];
  return (
    <MaybeLink
      to={linkTo}
      title={summary.label}
      className={cn(
        'flex h-3.5 min-w-0 items-center justify-center gap-0.75 rounded-full px-1.5 text-caption font-medium',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        tone,
        className,
      )}
    >
      <Icon className="size-1.75 shrink-0" aria-hidden />
      <span role="status" className={cn('truncate', labelClassName)}>
        {summary.label}
      </span>
    </MaybeLink>
  );
}
