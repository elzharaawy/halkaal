import { relayStatusSchema, type RelayStatus } from '@tably/domain';
import {
  Button,
  Card,
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarItem,
  SidebarNav,
  StatusPill,
} from '@tably/ui';
import {
  CloudOff,
  Download,
  LayoutGrid,
  LogOut,
  Printer,
  RefreshCw,
  Server,
  SquareTerminal,
  Tablet,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { countdown, relayShortId, uptime } from './format';
import { Logs } from './logs';
import { Overview } from './overview';
import { Printing } from './printing';
import { ConsoleSignIn, signOut, useIdleSignOut } from './sign-in';
import { Software } from './software';
import { Sync } from './sync';
import { Terminals } from './terminals';

/** The pages, in the design's order. All of them read this PC only, so they work without internet. */
const PAGES: {
  path: string;
  label: string;
  icon: LucideIcon;
  page: (status: RelayStatus) => ReactNode;
}[] = [
  { path: '', label: 'Overview', icon: LayoutGrid, page: (s) => <Overview status={s} /> },
  { path: 'terminals', label: 'Terminals', icon: Tablet, page: () => <Terminals /> },
  { path: 'sync', label: 'Sync', icon: RefreshCw, page: (s) => <Sync status={s} /> },
  { path: 'printing', label: 'Printing', icon: Printer, page: () => <Printing /> },
  { path: 'software', label: 'Software', icon: Download, page: (s) => <Software status={s} /> },
  { path: 'logs', label: 'Logs', icon: SquareTerminal, page: () => <Logs /> },
];

/** Poll the Relay's status every 2 s (it is on the same machine, so this is cheap). */
function useRelayStatus() {
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const res = await fetch('/relay/status');
        const next = relayStatusSchema.parse(await res.json());
        if (live) {
          setStatus(next);
          setError(null);
        }
      } catch {
        if (live) setError('The Relay service is not answering');
      }
      if (live) timer = setTimeout(() => void load(), 2000);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { status, error, reload };
}

/** Re-render every second for the code's countdown. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function App() {
  const { status, error, reload } = useRelayStatus();
  const pairing = status?.pairing;
  const identity = pairing?.status === 'paired' ? pairing.identity : null;
  // Paired: a manager's PIN first (plan §12). Signed out after 15 idle minutes.
  const session = status?.console;
  const locked = !!session?.required && !session.signedIn;
  useIdleSignOut(!!session?.signedIn, reload);
  // The Relay serves index.html for every /console/ path.
  const last = window.location.pathname.replace(/\/$/, '').split('/').pop();
  const page = PAGES.find((p) => p.path === last) ?? PAGES[0]!;
  return (
    <div className="flex h-dvh bg-background text-foreground">
      <Sidebar className="w-36">
        <SidebarHeader className="h-auto py-2.5">
          <Server className="size-3 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0">
            <div className="text-title-sm font-semibold">Tably Relay</div>
            <div className="truncate text-body-sm text-muted-foreground">
              {identity
                ? `${identity.locationName} · ${relayShortId(identity.deviceId)}`
                : 'Not paired yet'}
            </div>
          </div>
        </SidebarHeader>
        <SidebarNav>
          {/* Before pairing there is only the code to show. */}
          {(locked ? [] : identity ? PAGES : PAGES.slice(0, 1)).map((p) => (
            <SidebarItem
              key={p.path}
              href={`/console/${p.path}`}
              active={p === page}
              icon={<p.icon aria-hidden />}
            >
              {p.label}
            </SidebarItem>
          ))}
        </SidebarNav>
        {status ? (
          <SidebarFooter className="text-body-sm text-muted-foreground">
            {session?.signedIn ? (
              <div className="flex items-center justify-between gap-1 text-foreground">
                <span className="truncate">{session.signedIn.name}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void signOut().then(reload)}
                  aria-label="Sign out"
                >
                  <LogOut aria-hidden />
                </Button>
              </div>
            ) : null}
            <span>
              v{status.version} · {uptime(status.uptimeSeconds)}
            </span>
            <span>{status.baseUrl}</span>
          </SidebarFooter>
        ) : null}
      </Sidebar>

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-4">
        {error ? (
          <p role="alert" className="rounded-lg bg-danger-soft p-2 text-body-lg text-danger">
            {error}
          </p>
        ) : null}
        {!status || !pairing ? null : pairing.status === 'paired' && locked ? (
          <ConsoleSignIn onSignedIn={reload} />
        ) : pairing.status === 'paired' ? (
          page.page(status)
        ) : (
          <Pairing status={status} />
        )}
      </main>
    </div>
  );
}

function Pairing({ status }: { status: RelayStatus }) {
  const now = useNow();
  const pairing = status.pairing;
  return (
    <>
      <h1 className="text-display font-semibold">Pair this Relay</h1>
      {pairing.status === 'waiting' ? (
        <Card role="status" className="flex items-start gap-1.5 border-0 bg-warning-soft p-2.5">
          <CloudOff className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="text-body-lg">
            <strong>Can&apos;t reach Tably cloud.</strong> The Relay needs the internet once to
            pair. Check the cable to the router; it keeps trying. ({pairing.error})
          </p>
        </Card>
      ) : null}
      {pairing.status === 'unpaired' ? (
        <Card className="grid max-w-120 gap-2.5 p-3">
          <div>
            <h2 className="text-title font-semibold">Enter this code in Tably HQ</h2>
            <p className="text-body-lg text-muted-foreground">
              In HQ, open Devices › Pair a Relay, choose this venue&apos;s location and type the
              code. A new code appears every 10 minutes.
            </p>
          </div>
          <div className="flex gap-1.5" role="group" aria-label={`Pairing code ${pairing.code}`}>
            {pairing.code.split('').map((ch, i) => (
              <span
                key={i}
                aria-hidden
                className="flex h-8 w-6.5 items-center justify-center rounded-lg border-2 bg-surface text-amount-lg font-bold"
              >
                {ch}
              </span>
            ))}
          </div>
          <p className="text-body text-muted-foreground">
            New code in {countdown(pairing.expiresAt, now)}
          </p>
        </Card>
      ) : null}
      <Card className="grid max-w-120 gap-1 p-3" aria-label="This Relay on the network">
        <h2 className="text-title-sm font-semibold">On this network</h2>
        <div className="flex justify-between text-body-lg">
          <span>Address for tablets</span>
          <span className="tabular-nums">{status.baseUrl}</span>
        </div>
        <div className="flex justify-between text-body-lg">
          <span>Tably cloud</span>
          {pairing.status === 'waiting' ? (
            <StatusPill tone="warning">Offline</StatusPill>
          ) : (
            <StatusPill tone="success">Online</StatusPill>
          )}
        </div>
      </Card>
    </>
  );
}
