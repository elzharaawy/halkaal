import type { AuditEntry, Location, QuarantinedEvent, ReplayResult } from '@tably/domain';
import {
  Button,
  Card,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { CircleCheck, RotateCcw, TriangleAlert } from 'lucide-react';
import { useFetcher } from 'react-router';
import { PageHeader, fail, type ActionResult } from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/devices-sync';

export const meta: Route.MetaFunction = () => [{ title: 'Relay sync · Tably HQ' }];

export const handle: PageHandle = { section: 'Devices', title: 'Relay sync' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [locs, saved] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    readLocationId(request),
  ]);
  const currentLocationId =
    locs.locations.length === 1
      ? locs.locations[0]!.id
      : locs.locations.some((l) => l.id === saved)
        ? saved
        : null;
  const query = new URLSearchParams({ status: 'all' });
  if (currentLocationId) query.set('locationId', currentLocationId);
  const { events } = await apiOrThrow<{ events: QuarantinedEvent[] }>(
    context,
    `/sync-quarantine?${query}`,
  );
  const audit = new URLSearchParams();
  if (currentLocationId) audit.set('locationId', currentLocationId);
  const { entries } = await apiOrThrow<{ entries: AuditEntry[] }>(context, `/audit-log?${audit}`);
  const locationName = new Map(locs.locations.map((l) => [l.id, l.name]));
  return {
    events: events.map((e) => ({ ...e, locationName: locationName.get(e.locationId) ?? '' })),
    flagged: entries.map((e) => ({ ...e, locationName: locationName.get(e.locationId) ?? '' })),
  };
}

export type SyncActionResult = ActionResult | { ok: true; result: ReplayResult };

export async function action({ request, context }: Route.ActionArgs): Promise<SyncActionResult> {
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const res = await api<ReplayResult>(context, `/sync-quarantine/${id}/replay`, {
    method: 'POST',
  });
  return res.ok ? { ok: true, result: res.data } : fail(res.error?.message ?? 'Could not retry');
}

/** Event names in words (the code name stays visible for support). */
const WHAT: Record<string, string> = {
  'payment.captured': 'Payment',
  'refund.issued': 'Refund',
  'shift.opened': 'Drawer opened',
  'shift.counted': 'Drawer counted',
  'shift.closed': 'Drawer closed',
  'cash.moved': 'Cash in / out',
  'ticket.bumped': 'Ticket bumped',
  'ticket.recalled': 'Ticket recalled',
  'item.availability_set': 'Item 86',
  'device.paired': 'Tablet paired',
  'pin.locked': 'PIN locked',
};
const what = (type: string) => WHAT[type] ?? (type.startsWith('order.') ? 'Order change' : type);

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

function RetryButton({ event }: { event: QuarantinedEvent }) {
  const fetcher = useFetcher<SyncActionResult>();
  const data = fetcher.data;
  const result = data && data.ok && 'result' in data ? data.result : null;
  return (
    <fetcher.Form method="post" className="flex flex-col items-end gap-0.5">
      <input type="hidden" name="id" value={event.id} />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={fetcher.state !== 'idle'}
        aria-label={`Retry ${what(event.type)} seq ${event.seq}`}
      >
        <RotateCcw aria-hidden /> Retry
      </Button>
      {data && !data.ok ? <span className="text-body-sm text-danger">{data.error}</span> : null}
      {result?.error ? (
        <span className="text-body-sm text-danger">Still failing: {result.error.message}</span>
      ) : null}
    </fetcher.Form>
  );
}

/** Why the audit log flagged it: removed in HQ, or a PIN HQ had replaced (with when HQ did it). */
function FlagReason({ entry }: { entry: AuditEntry }) {
  const removed = entry.kind === 'relay.removed_staff';
  const at = removed ? entry.details.removedAt : entry.details.pinChangedAt;
  return (
    <div className="leading-tight">
      <StatusPill tone="warning">{removed ? 'Removed in HQ' : 'Old PIN'}</StatusPill>
      {typeof at === 'string' ? (
        <div className="mt-0.5 text-body-sm text-muted-foreground tabular-nums">
          {removed ? 'Removed' : 'New PIN set'} {when(at)}
        </div>
      ) : null}
    </div>
  );
}

export default function DevicesSync({ loaderData }: Route.ComponentProps) {
  const { events, flagged } = loaderData;
  const open = events.filter((e) => e.status === 'open');
  const replayed = events
    .filter((e) => e.status === 'replayed')
    .toReversed()
    .slice(0, 20);
  return (
    <>
      <PageHeader description="Changes made at the venue that the cloud could not apply. Sales and payments are never lost: they wait here until the cause is fixed and they are retried." />
      {open.length > 0 ? (
        <Card role="alert" className="flex items-start gap-1.5 border-0 bg-warning-soft p-2.5">
          <TriangleAlert className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="text-body-lg">
            <strong>
              {open.length} change{open.length === 1 ? '' : 's'} waiting.
            </strong>{' '}
            Fix the reason shown (for example a missing account in the chart of accounts), then
            retry. Later changes to the same order or drawer wait behind the first one and go with
            it, in order.
          </p>
        </Card>
      ) : (
        <Card className="flex items-center gap-1.5 p-2.5">
          <CircleCheck className="size-2.5 shrink-0 text-success" aria-hidden />
          <p className="text-body-lg">Every change from your Relays has been applied.</p>
        </Card>
      )}
      {open.length > 0 ? (
        <Table aria-label="Waiting changes">
          <TableHeader>
            <TableRow>
              <TableHead>Change</TableHead>
              <TableHead>Happened</TableHead>
              <TableHead>Relay</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {open.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="h-8">
                  <div className="leading-tight">
                    <div className="font-medium">{what(e.type)}</div>
                    <div className="font-mono text-body-sm text-muted-foreground">
                      {e.type} · seq {e.seq}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {when(e.occurredAt)}
                </TableCell>
                <TableCell>
                  <div className="leading-tight">
                    <div>{e.relayName}</div>
                    <div className="text-body-sm text-muted-foreground">{e.locationName}</div>
                  </div>
                </TableCell>
                <TableCell className="max-w-60">
                  {e.reasonCode === 'HELD_BEHIND' ? (
                    <StatusPill>Waiting for an earlier change</StatusPill>
                  ) : (
                    <div className="leading-tight">
                      <StatusPill tone="warning">
                        {e.reasonCode === 'AFTER_REVOCATION' ? 'After replacement' : e.reasonCode}
                      </StatusPill>
                      <div className="mt-0.5 text-body-sm text-muted-foreground">{e.reason}</div>
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <RetryButton event={e} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      {flagged.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-title-sm font-semibold">Flagged: removed staff and old PINs</h2>
          <p className="text-body-lg text-muted-foreground">
            HQ removed these people, or gave them a new PIN, while the Relay was offline, so its
            tablets still let them in with the old one. Their changes count (the sales happened);
            check them with the venue.
          </p>
          <Table aria-label="Changes by removed staff">
            <TableHeader>
              <TableRow>
                <TableHead>Who</TableHead>
                <TableHead>Why</TableHead>
                <TableHead>Change</TableHead>
                <TableHead>Happened</TableHead>
                <TableHead>Relay</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {flagged.map((e) => (
                <TableRow key={e.id}>
                  <TableCell>
                    <div className="leading-tight">
                      <div className="font-medium">{e.actorName ?? 'Unknown'}</div>
                      {e.details.role === 'approved' ? (
                        <div className="text-body-sm text-muted-foreground">Approved it</div>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <FlagReason entry={e} />
                  </TableCell>
                  <TableCell>
                    {what(String(e.details.type ?? ''))}{' '}
                    <span className="font-mono text-body-sm text-muted-foreground">
                      seq {e.seq}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {when(e.occurredAt)}
                  </TableCell>
                  <TableCell>
                    <div className="leading-tight">
                      <div>{e.relayName}</div>
                      <div className="text-body-sm text-muted-foreground">{e.locationName}</div>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      {replayed.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-title-sm font-semibold">Recently fixed</h2>
          <Table aria-label="Recently fixed">
            <TableBody>
              {replayed.map((e) => (
                <TableRow key={e.id}>
                  <TableCell>
                    {what(e.type)}{' '}
                    <span className="font-mono text-body-sm text-muted-foreground">
                      seq {e.seq}
                    </span>
                  </TableCell>
                  <TableCell className="tabular-nums">{when(e.occurredAt)}</TableCell>
                  <TableCell>
                    <StatusPill tone="success">Applied</StatusPill>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {e.resolvedByName ? `Retried by ${e.resolvedByName}` : null}
                    {e.resolvedAt ? ` · ${when(e.resolvedAt)}` : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </>
  );
}
