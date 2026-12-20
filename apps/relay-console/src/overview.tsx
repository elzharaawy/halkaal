import {
  printerNeedsAttention,
  RELAY_CLOCK_WARN_MS,
  relayOverviewSchema,
  type RelayOverview,
  type RelayStatus,
} from '@tably/domain';
import {
  Button,
  Card,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '@tably/ui';
import {
  Clock,
  Cloud,
  CloudOff,
  LockKeyhole,
  Monitor,
  Printer,
  RefreshCw,
  Tablet,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { age, clock, every, offset, size } from './format';
import { PrinterPill, PrintMessage, printerDetail, useTestPrint } from './printing';

/** The sync queue and the devices on the network, every 2 s (the console is on the Relay's own machine). */
function useOverview() {
  const [overview, setOverview] = useState<RelayOverview | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const res = await fetch('/relay/overview');
        if (res.ok && live) setOverview(relayOverviewSchema.parse(await res.json()));
      } catch {
        // The status poll already shows when the Relay service is not answering.
      }
      if (live) timer = setTimeout(() => void load(), 2000);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  return overview;
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** A stat tile with the design's coloured icon square next to its label. */
function Tile({
  icon,
  tone,
  label,
  value,
  detail,
}: {
  icon: ReactNode;
  tone: 'success' | 'warning' | 'info' | 'primary';
  label: string;
  value: ReactNode;
  detail: ReactNode;
}) {
  const square = {
    success: 'bg-success-soft text-success',
    warning: 'bg-warning-soft text-warning',
    info: 'bg-info-soft text-info',
    primary: 'bg-primary-soft text-primary',
  }[tone];
  return (
    <StatTile
      className="gap-1 p-3"
      label={
        <span className="flex items-center gap-1.5 text-title-sm font-semibold text-foreground">
          <span
            className={cn('flex size-4.5 shrink-0 items-center justify-center rounded-md', square)}
          >
            {icon}
          </span>
          {label}
        </span>
      }
      value={value}
      detail={detail}
    />
  );
}

function RetryNow() {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      await fetch('/relay/sync', { method: 'POST' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button onClick={() => void retry()} disabled={busy}>
      <RefreshCw className={cn(busy && 'animate-spin')} aria-hidden />
      {busy ? 'Syncing…' : 'Retry sync now'}
    </Button>
  );
}

/** The Relay console overview (design relay-console-overview). */
export function Overview({ status }: { status: RelayStatus }) {
  const overview = useOverview();
  const now = useNow();
  const { sync, hqData } = status;
  const online = sync.cloud !== 'down';
  const lastContact = sync.lastSuccessAt ? clock(sync.lastSuccessAt) : null;
  const devices = overview?.devices ?? [];
  const terminals = devices.filter((d) => d.kind === 'terminal');
  const screens = devices.filter((d) => d.kind === 'kds');
  const screensOnline = screens.filter((d) => d.online).length;
  const printers = overview?.printers ?? [];
  const attention = printers.filter(printerNeedsAttention);
  const test = useTestPrint();
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h1 className="flex-1 text-display font-semibold">Overview</h1>
        <Button variant="outline" onClick={() => void test.run()} disabled={test.busy}>
          <Printer aria-hidden />
          Test print
        </Button>
        <RetryNow />
      </div>
      <PrintMessage message={test.message} />

      {online ? null : (
        <Card role="status" className="flex items-start gap-1.5 border-0 bg-warning-soft p-2.5">
          <WifiOff className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="text-body-lg">
            <strong>
              No internet since {clock(sync.offlineSince ?? sync.lastAttemptAt ?? '')}.
            </strong>{' '}
            The venue is trading normally on this Relay. Changes are stored here and will upload in
            order when the connection returns.
          </p>
        </Card>
      )}
      {status.https.on && !status.https.name ? (
        <Card role="alert" className="flex items-start gap-1.5 border-0 bg-warning-soft p-2.5">
          <LockKeyhole className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="text-body-lg">
            <strong>Waiting for this Relay&apos;s security certificate.</strong> Tablets connect
            over HTTPS, so they cannot reach the Relay until it arrives from Tably cloud.
          </p>
        </Card>
      ) : null}
      {sync.clockOffsetMs !== null && Math.abs(sync.clockOffsetMs) > RELAY_CLOCK_WARN_MS ? (
        <Card role="alert" className="flex items-start gap-1.5 border-0 bg-warning-soft p-2.5">
          <Clock className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="text-body-lg">
            <strong>
              This PC&apos;s clock is {offset(sync.clockOffsetMs)}{' '}
              {sync.clockOffsetMs > 0 ? 'behind' : 'ahead of'} Tably&apos;s.
            </strong>{' '}
            Sales are timed by this clock, so set it to the right time (turn on automatic time in
            Windows date and time settings). Past 5 minutes it can no longer sync.
          </p>
        </Card>
      ) : null}
      {sync.held > 0 ? (
        <Card role="alert" className="flex items-start gap-1.5 border-0 bg-danger-soft p-2.5">
          <TriangleAlert className="mt-0.5 size-2.5 shrink-0 text-danger" aria-hidden />
          <p className="text-body-lg">
            <strong>
              {sync.held} change{sync.held === 1 ? '' : 's'} could not be applied in the cloud.
            </strong>{' '}
            Nothing is lost: they are kept until a manager fixes the cause in Tably HQ (Devices ›
            Relay sync).
          </p>
        </Card>
      ) : null}

      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <Tile
          icon={online ? <Cloud className="size-2.5" /> : <CloudOff className="size-2.5" />}
          tone={online ? 'success' : 'warning'}
          label="Cloud connection"
          value={online ? 'Online' : 'Offline'}
          detail={
            <>
              {online
                ? lastContact
                  ? `Last sync ${lastContact}`
                  : 'Connecting…'
                : `${lastContact ? `Last contact ${lastContact} · ` : ''}retrying ${every(sync.nextAttemptInMs)}`}
              <br />
              {hqData
                ? `HQ data: ${hqData.items} items, ${hqData.staff} staff, ${hqData.tables} tables (${clock(hqData.receivedAt)})`
                : 'Menu, staff and tables arrive once the cloud is reached'}
            </>
          }
        />
        <Tile
          icon={<RefreshCw className="size-2.5" />}
          tone="info"
          label="Queued changes"
          value={sync.pending}
          detail={
            sync.pending > 0 && sync.oldestPendingAt
              ? `Oldest ${age(sync.oldestPendingAt, now)} · ${size(sync.pendingBytes)}`
              : sync.lastUploadAt
                ? `All sent · last upload ${clock(sync.lastUploadAt)}`
                : 'Nothing waiting'
          }
        />
        <Tile
          icon={<Tablet className="size-2.5" />}
          tone="success"
          label="Connected tablets"
          value={`${terminals.filter((d) => d.online).length} of ${terminals.length}`}
          detail={
            screens.length
              ? `Plus ${screensOnline} kitchen screen${screensOnline === 1 ? '' : 's'}`
              : 'No kitchen screens'
          }
        />
        <Tile
          icon={<Printer className="size-2.5" />}
          tone={attention.length ? 'warning' : 'success'}
          label="Printers"
          value={
            !overview
              ? '…'
              : printers.length === 0
                ? 'None yet'
                : attention.length
                  ? `${attention.length} need${attention.length === 1 ? 's' : ''} attention`
                  : `${printers.length} ready`
          }
          detail={
            printers.length === 0
              ? 'Add them on the Printing page'
              : attention.length
                ? attention.map((p) => `${p.name}: ${printerDetail(p).toLowerCase()}`).join(' · ')
                : printers.map((p) => p.name).join(' · ')
          }
        />
      </div>

      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
        <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="sync-queue">
          <h2 id="sync-queue" className="text-title-sm font-semibold">
            Sync queue
          </h2>
          <Table aria-labelledby="sync-queue">
            <TableHeader>
              <TableRow>
                <TableHead>Event</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview && overview.queue.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground">
                    No changes yet.
                  </TableCell>
                </TableRow>
              ) : null}
              {overview?.queue.map((e) => (
                <TableRow key={e.seq}>
                  <TableCell className="h-7">
                    {e.type}
                    {e.label ? ` ${e.label}` : ''}
                  </TableCell>
                  <TableCell>{e.source}</TableCell>
                  <TableCell className="text-right tabular-nums">{size(e.sizeBytes)}</TableCell>
                  <TableCell>
                    {e.status === 'pending' ? (
                      <StatusPill tone="warning">Pending sync</StatusPill>
                    ) : (
                      <StatusPill tone="success">Synced</StatusPill>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>

        <Card className="flex flex-col gap-1 p-3" aria-labelledby="on-network">
          <h2 id="on-network" className="text-title-sm font-semibold">
            On this network
          </h2>
          {devices.length === 0 && printers.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">
              No tablets yet: add them on the Terminals page.
            </p>
          ) : (
            <ul className="flex flex-col divide-y border-t">
              {devices.map((d) => (
                <li key={d.id} className="flex h-7 items-center gap-1.5">
                  {d.kind === 'kds' ? (
                    <Monitor className="size-2.5 shrink-0" aria-hidden />
                  ) : (
                    <Tablet className="size-2.5 shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate text-body-lg">{d.name}</span>
                  <span className="truncate text-body text-muted-foreground">
                    {d.kind === 'kds'
                      ? 'Kitchen screen'
                      : (d.staffName ?? (d.online ? 'No one signed in' : ''))}
                  </span>
                  {d.online ? (
                    <StatusPill tone="success">Online</StatusPill>
                  ) : (
                    <StatusPill>
                      {d.lastSeenAt ? `Seen ${age(d.lastSeenAt, now)} ago` : 'Not seen'}
                    </StatusPill>
                  )}
                </li>
              ))}
              {printers.map((p) => (
                <li key={p.id} className="flex h-7 items-center gap-1.5">
                  <Printer className="size-2.5 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-body-lg">{p.name}</span>
                  <span className="truncate text-body text-muted-foreground">{p.detail}</span>
                  <PrinterPill printer={p} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
