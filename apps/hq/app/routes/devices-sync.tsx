import {
  CHANGED_ELSEWHERE,
  formatMinor,
  relayEventLabel as what,
  type AuditEntry,
  type Location,
  type QuarantinedEvent,
  type ReplayResult,
} from '@tably/domain';
import {
  Button,
  Card,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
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
import {
  Field,
  FormError,
  PageHeader,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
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
  if (form.get('intent') === 'keep') {
    const res = await api<ReplayResult>(context, `/sync-quarantine/${id}/keep`, {
      method: 'POST',
      body: { reason: String(form.get('reason') ?? '') },
    });
    return res.ok ? { ok: true } : fail(res.error?.message ?? 'Could not save it');
  }
  const res = await api<ReplayResult>(context, `/sync-quarantine/${id}/replay`, {
    method: 'POST',
  });
  return res.ok ? { ok: true, result: res.data } : fail(res.error?.message ?? 'Could not retry');
}

/** "Payment of $12.25 on bill #41", as far as the event says. */
const about = (e: QuarantinedEvent): string =>
  [
    what(e.type),
    e.moneyMinor ? `of ${formatMinor(e.moneyMinor)}` : null,
    e.orderNumber ? `on bill #${e.orderNumber}` : null,
  ]
    .filter(Boolean)
    .join(' ');

/** Tably's version of the bill or drawer stays; what the Relay did with it is closed without being booked. */
function KeepButton({ event }: { event: QuarantinedEvent }) {
  const fetcher = useFetcher<SyncActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Keep Tably’s version instead of ${about(event)}`}
        >
          Keep Tably’s version
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Keep Tably’s version"
        description="Everything this Relay still has waiting for the same bill or drawer is closed without being booked. It stays on record here with your reason."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="keep" />
          <input type="hidden" name="id" value={event.id} />
          <p className="text-body-lg font-medium">{about(event)}</p>
          <p className="rounded-md bg-warning-soft px-1.5 py-1 text-body-lg">
            If money was taken from a guest twice, give it back on the card machine or from the
            drawer first. Tably cannot do that for you here.
          </p>
          <Field htmlFor={`keep-${event.id}`} label="Reason">
            <input
              id={`keep-${event.id}`}
              name="reason"
              required
              maxLength={300}
              placeholder="Given back on the card machine"
              className="h-4.5 rounded-md border border-border bg-surface px-1.5 text-body"
            />
          </Field>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              Keep Tably’s version
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

const REASONS: Record<string, string> = {
  AFTER_REVOCATION: 'After replacement',
  [CHANGED_ELSEWHERE]: 'Changed elsewhere',
};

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
  const clockOf = useClockOf();
  const removed = entry.kind === 'relay.removed_staff';
  const at = removed ? entry.details.removedAt : entry.details.pinChangedAt;
  return (
    <div className="leading-tight">
      <StatusPill tone="warning">{removed ? 'Removed in HQ' : 'Old PIN'}</StatusPill>
      {typeof at === 'string' ? (
        <div className="mt-0.5 text-body-sm text-muted-foreground tabular-nums">
          {removed ? 'Removed' : 'New PIN set'} {clockOf(entry.locationId).dayTime(at)}
        </div>
      ) : null}
    </div>
  );
}

export default function DevicesSync({ loaderData }: Route.ComponentProps) {
  const clockOf = useClockOf();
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
            it, in order. When the same bill went on elsewhere, you can keep Tably&rsquo;s version
            instead.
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
                    <div className="font-medium">{about(e)}</div>
                    <div className="font-mono text-body-sm text-muted-foreground">
                      {e.type} · seq {e.seq}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {clockOf(e.locationId).dayTime(e.occurredAt)}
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
                        {REASONS[e.reasonCode] ?? e.reasonCode}
                      </StatusPill>
                      <div className="mt-0.5 text-body-sm text-muted-foreground">{e.reason}</div>
                    </div>
                  )}
                </TableCell>
                <TableCell className="py-1 text-right">
                  <div className="flex flex-col items-end gap-0.5">
                    <RetryButton event={e} />
                    {e.canKeep && e.reasonCode !== 'HELD_BEHIND' ? <KeepButton event={e} /> : null}
                  </div>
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
                    {clockOf(e.locationId).dayTime(e.occurredAt)}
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
          <h2 className="text-title-sm font-semibold">Recently settled</h2>
          <Table aria-label="Recently settled">
            <TableBody>
              {replayed.map((e) => (
                <TableRow key={e.id}>
                  <TableCell>
                    {about(e)}{' '}
                    <span className="font-mono text-body-sm text-muted-foreground">
                      seq {e.seq}
                    </span>
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {clockOf(e.locationId).dayTime(e.occurredAt)}
                  </TableCell>
                  <TableCell>
                    {e.keptReason ? (
                      <StatusPill>Not booked</StatusPill>
                    ) : (
                      <StatusPill tone="success">Applied</StatusPill>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {e.resolvedByName
                      ? `${e.keptReason ? 'Tably’s version kept' : 'Retried'} by ${e.resolvedByName}`
                      : null}
                    {e.resolvedAt ? ` · ${clockOf(e.locationId).dayTime(e.resolvedAt)}` : null}
                    {e.keptReason ? <div className="text-foreground">{e.keptReason}</div> : null}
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
