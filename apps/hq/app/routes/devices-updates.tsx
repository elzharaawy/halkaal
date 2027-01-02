import type { RelayRollout, RelayRolloutLocation, RelayUpdateState } from '@tably/domain';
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
  type BadgeTone,
} from '@tably/ui';
import { CirclePause, CirclePlay, Info, Rocket, TriangleAlert } from 'lucide-react';
import { useFetcher } from 'react-router';
import { PageHeader, fail, type ActionResult } from '../components/bits';
import { useClock, useClockOf } from '../components/location-clock';
import { api, apiOrThrow } from '../lib/api.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/devices-updates';

export const meta: Route.MetaFunction = () => [{ title: 'Relay updates · Tably HQ' }];

export const handle: PageHandle = { section: 'Devices', title: 'Relay updates' };

export async function loader({ context }: Route.LoaderArgs) {
  return apiOrThrow<RelayRollout>(context, '/relay-rollout');
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = String(form.get('intent') ?? '');
  const res =
    intent === 'pilot'
      ? await api<RelayRollout>(
          context,
          `/locations/${String(form.get('locationId'))}/relay-pilot`,
          {
            method: 'PUT',
            body: { pilot: form.get('pilot') === 'true' },
          },
        )
      : await api<RelayRollout>(context, '/relay-rollout', {
          method: 'PATCH',
          body:
            intent === 'everyone'
              ? { everyoneVersion: String(form.get('version')) }
              : { paused: intent === 'pause' },
        });
  return res.ok ? { ok: true } : fail(res.error?.message ?? 'Could not change the rollout');
}

const STATE: Record<RelayUpdateState, { tone: BadgeTone; label: string }> = {
  unknown: { tone: 'neutral', label: 'Not reported' },
  off: { tone: 'neutral', label: 'Updates off' },
  up_to_date: { tone: 'success', label: 'Up to date' },
  available: { tone: 'info', label: 'Update available' },
  waiting: { tone: 'info', label: 'Ready to install' },
  paused: { tone: 'warning', label: 'Paused' },
  rolled_back: { tone: 'danger', label: 'Rolled back' },
  error: { tone: 'danger', label: 'Update error' },
};

/** The line under the state pill: what the Relay is doing about updates, in words. */
function stateDetail(l: RelayRolloutLocation): string | null {
  const s = l.relay?.software;
  if (!l.relay) return 'No Relay paired';
  if (!s) return 'Its version does not report update status';
  switch (l.state) {
    case 'off':
      return 'Not running as the Tably Relay service';
    case 'waiting': {
      const why = s.waitingFor.map((w) =>
        w === 'drawer' ? 'the drawer to close' : 'changes to upload',
      );
      return why.length
        ? `${s.staged} waits for ${why.join(' and ')}`
        : `Installs ${s.staged} within a minute`;
    }
    case 'available':
      return `${l.offered} downloads at its next check`;
    case 'rolled_back':
      return `${s.failed.at(-1)} failed its health check here and was undone`;
    case 'error':
      return s.error;
    default:
      return null;
  }
}

function ActionButton({
  intent,
  fields = {},
  children,
  variant = 'outline',
  label,
}: {
  intent: string;
  fields?: Record<string, string>;
  children: React.ReactNode;
  variant?: 'outline' | 'primary';
  label?: string;
}) {
  const fetcher = useFetcher<ActionResult>();
  return (
    <fetcher.Form method="post" className="flex flex-col items-end gap-0.5">
      <input type="hidden" name="intent" value={intent} />
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <Button
        type="submit"
        variant={variant}
        disabled={fetcher.state !== 'idle'}
        aria-label={label}
      >
        {children}
      </Button>
      {fetcher.data && !fetcher.data.ok ? (
        <span className="text-body-sm text-danger">{fetcher.data.error}</span>
      ) : null}
    </fetcher.Form>
  );
}

export default function DevicesUpdates({ loaderData }: Route.ComponentProps) {
  const clock = useClock();
  const clockOf = useClockOf();
  const r = loaderData;
  const newest = r.releases[0] ?? null;
  const pilots = r.locations.filter((l) => l.pilot).length;
  const toEveryone = newest && newest.version !== r.everyoneVersion ? newest.version : null;
  return (
    <>
      <PageHeader
        description="Relays update themselves when the venue is quiet: drawer closed and every change uploaded. A new release goes to pilot locations first; release it to everyone once they run it well."
        actions={
          r.canManage ? (
            r.paused ? (
              <ActionButton intent="resume" variant="primary">
                <CirclePlay aria-hidden /> Resume updates
              </ActionButton>
            ) : (
              <ActionButton intent="pause">
                <CirclePause aria-hidden /> Pause updates
              </ActionButton>
            )
          ) : null
        }
      />
      {!r.updatesConfigured ? (
        <Card className="flex items-start gap-1.5 border-0 bg-info-soft p-2.5">
          <Info className="mt-0.5 size-2.5 shrink-0 text-info" aria-hidden />
          <p className="text-body-lg">
            This cloud has no Relay releases set up, so no updates are offered.
          </p>
        </Card>
      ) : null}
      {r.paused ? (
        <Card role="alert" className="flex items-start gap-1.5 border-0 bg-warning-soft p-2.5">
          <TriangleAlert className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="text-body-lg">
            <strong>Updates are paused.</strong> No Relay downloads or installs a new version until
            they are resumed
            {r.updatedByName && r.updatedAt
              ? ` (paused by ${r.updatedByName}, ${clock.dayTime(r.updatedAt)})`
              : ''}
            . A version already downloaded still waits.
          </p>
        </Card>
      ) : null}

      <Card className="flex flex-wrap items-center gap-3 p-2.5">
        <div className="min-w-24 flex-1">
          <div className="text-body-sm text-muted-foreground">Newest release</div>
          <div className="text-title-sm tabular-nums">{newest ? newest.version : 'None yet'}</div>
          {newest ? (
            <div className="text-body-sm text-muted-foreground">
              Published {clock.dayTime(newest.createdAt)}
            </div>
          ) : null}
        </div>
        <div className="min-w-24 flex-1">
          <div className="text-body-sm text-muted-foreground">Released to everyone</div>
          <div className="text-title-sm tabular-nums">{r.everyoneVersion ?? 'Pilots only'}</div>
          <div className="text-body-sm text-muted-foreground">
            {pilots} pilot location{pilots === 1 ? '' : 's'} get{pilots === 1 ? 's' : ''} new
            releases first
          </div>
        </div>
        {r.canManage && toEveryone ? (
          <ActionButton intent="everyone" fields={{ version: toEveryone }} variant="primary">
            <Rocket aria-hidden /> Release {toEveryone} to everyone
          </ActionButton>
        ) : null}
      </Card>

      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Location</TableHead>
              <TableHead>Relay</TableHead>
              <TableHead>Version</TableHead>
              <TableHead>Update</TableHead>
              <TableHead>Last seen</TableHead>
              <TableHead className="text-right">Rollout</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.locations.map((l) => {
              const state = STATE[l.state];
              const detail = stateDetail(l);
              return (
                <TableRow key={l.locationId}>
                  <TableCell className="font-medium">
                    {l.locationName}
                    {l.pilot ? (
                      <StatusPill tone="primary" className="ml-1">
                        Pilot
                      </StatusPill>
                    ) : null}
                  </TableCell>
                  <TableCell>{l.relay?.relayName ?? '—'}</TableCell>
                  <TableCell className="tabular-nums">
                    {l.relay?.software?.version ?? '—'}
                  </TableCell>
                  <TableCell>
                    <div className="leading-tight">
                      <StatusPill tone={state.tone}>{state.label}</StatusPill>
                      {detail ? (
                        <div className="mt-0.5 text-body-sm text-muted-foreground">{detail}</div>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    {l.relay
                      ? l.relay.lastSeenAt
                        ? clockOf(l.locationId).dayTime(l.relay.lastSeenAt)
                        : 'Never'
                      : '—'}
                  </TableCell>
                  <TableCell className="text-right">
                    {r.canManage ? (
                      <ActionButton
                        intent="pilot"
                        fields={{ locationId: l.locationId, pilot: String(!l.pilot) }}
                        label={`${l.pilot ? 'Remove' : 'Make'} ${l.locationName} ${l.pilot ? 'from pilots' : 'a pilot'}`}
                      >
                        {l.pilot ? 'Remove from pilots' : 'Make pilot'}
                      </ActionButton>
                    ) : (
                      <span className="text-body-sm text-muted-foreground">
                        {l.pilot ? 'Pilot' : 'Everyone'}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
