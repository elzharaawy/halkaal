import type { Device, HqPrinters, Location, QuarantinedEvent } from '@tably/domain';
import {
  Button,
  Card,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Download, Monitor, Plus, Printer, Server, Tablet, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { useClock, useClockOf } from '../components/location-clock';
import type { Clock } from '../lib/clock';
import { revokeQuestion, stillWorks } from '../lib/devices';
import { api, apiOrThrow } from '../lib/api.server';
import { needsLook, printerStatus, printsOf } from '../lib/printers';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/devices';

export const meta: Route.MetaFunction = () => [{ title: 'Devices · Tably HQ' }];

export const handle: PageHandle = { section: 'Devices', title: 'Devices' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [locs, devices, saved, held, printers] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    apiOrThrow<{ devices: Device[] }>(context, '/devices'),
    readLocationId(request),
    apiOrThrow<{ events: QuarantinedEvent[] }>(context, '/sync-quarantine'),
    apiOrThrow<HqPrinters>(context, '/printers'),
  ]);
  // A head office has no tablets, screens or Relay.
  const venues = locs.locations.filter((l) => l.kind === 'venue');
  const currentLocationId =
    venues.length === 1 ? venues[0]!.id : venues.some((l) => l.id === saved) ? saved : null;
  return {
    // Rendered on the server and the client alike, so "12s ago" does not differ at hydration.
    now: Date.now(),
    locations: venues,
    currentLocationId,
    devices: devices.devices.filter(
      (d) => !currentLocationId || d.locationId === currentLocationId,
    ),
    held: held.events.filter((e) => !currentLocationId || e.locationId === currentLocationId)
      .length,
    printers: printers.locations
      .filter((l) => !currentLocationId || l.locationId === currentLocationId)
      .flatMap((place) => place.printers.map((p) => ({ place, p }))),
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export type DevicesActionResult =
  ActionResult | { ok: true; pairing: { code: string; expiresAt: string } };

export async function action({ request, context }: Route.ActionArgs): Promise<DevicesActionResult> {
  const form = await request.formData();
  const intent = text(form, 'intent');
  if (intent === 'pairing-code') {
    const result = await api<{ code: string; expiresAt: string }>(
      context,
      '/devices/pairing-codes',
      {
        method: 'POST',
        body: {
          locationId: text(form, 'locationId'),
          kind: text(form, 'kind'),
          name: text(form, 'name'),
        },
      },
    );
    return result.ok
      ? { ok: true, pairing: result.data }
      : fail(result.error?.message ?? 'Could not create a code');
  }
  if (intent === 'revoke') {
    const result = await api(context, `/devices/${text(form, 'id')}`, { method: 'DELETE' });
    return result.ok ? { ok: true } : fail(result.error?.message ?? 'Could not revoke the device');
  }
  return fail('Unknown action');
}

function PairDevice({
  locations,
  currentLocationId,
}: {
  locations: Location[];
  currentLocationId: string | null;
}) {
  const clock = useClock();
  const fetcher = useFetcher<DevicesActionResult>({ key: 'pair-device' });
  const data = fetcher.data;
  const pairing = data && data.ok && 'pairing' in data ? data.pairing : null;
  const busy = fetcher.state !== 'idle';
  return (
    <Modal>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Pair a device
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Pair a device"
        description="Create a one-time code, then enter it on the terminal or kitchen display. It works once and expires in 10 minutes."
      >
        {pairing ? (
          <div className="grid gap-2 text-center">
            <p className="text-sm text-muted-foreground">Enter this code on the device:</p>
            <p
              aria-label="Pairing code"
              className="text-5xl font-semibold tracking-[0.3em] tabular-nums"
            >
              {pairing.code}
            </p>
            <p className="text-sm text-muted-foreground">
              Expires at {clock.time(pairing.expiresAt)}.
            </p>
            <ModalFooter>
              <ModalClose asChild>
                <Button>Done</Button>
              </ModalClose>
            </ModalFooter>
          </div>
        ) : (
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="intent" value="pairing-code" />
            <TextField
              id="dev-name"
              name="name"
              label="Device name"
              placeholder="e.g. Bar tablet"
              required
            />
            <div className="grid grid-cols-2 gap-2">
              <Field label="Type" htmlFor="dev-kind">
                <Select name="kind" defaultValue="terminal">
                  <SelectTrigger id="dev-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="terminal">Terminal (POS)</SelectItem>
                    <SelectItem value="kds">Kitchen display</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Location" htmlFor="dev-location">
                <Select name="locationId" defaultValue={currentLocationId ?? locations[0]?.id}>
                  <SelectTrigger id="dev-location">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {locations.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <FormError message={data && !data.ok ? data.error : null} />
            <ModalFooter>
              <ModalClose asChild>
                <Button variant="outline" type="button">
                  Cancel
                </Button>
              </ModalClose>
              <Button type="submit" disabled={busy}>
                {busy ? 'Creating…' : 'Create code'}
              </Button>
            </ModalFooter>
          </fetcher.Form>
        )}
      </ModalContent>
    </Modal>
  );
}

function RevokeButton({ device }: { device: Device }) {
  const fetcher = useFetcher<DevicesActionResult>();
  return (
    <fetcher.Form method="post">
      <input type="hidden" name="intent" value="revoke" />
      <input type="hidden" name="id" value={device.id} />
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        aria-label={`Revoke ${device.name}`}
        disabled={fetcher.state !== 'idle'}
        onClick={(e) => {
          if (!window.confirm(revokeQuestion(device))) e.preventDefault();
        }}
      >
        Revoke
      </Button>
    </fetcher.Form>
  );
}

const ONLINE_MS = 2 * 60_000;
const KIND = {
  terminal: { label: 'Terminal', detail: 'POS', Icon: Tablet },
  kds: { label: 'Kitchen', detail: 'Kitchen display', Icon: Monitor },
  relay: { label: 'Relay', detail: 'Venue service (offline mode)', Icon: Server },
} as const;

function ago(iso: string, now: number, clock: Clock) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400)
    return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m ago`;
  return clock.day(iso);
}

function DeviceStatus({ device, now }: { device: Device; now: number }) {
  if (device.revokedAt) {
    const still = stillWorks(device);
    return (
      <div className="grid justify-items-start gap-0.5">
        <StatusPill tone="danger">Revoked</StatusPill>
        {still ? <span className="text-body-sm text-warning">{still}</span> : null}
      </div>
    );
  }
  const seen = device.lastSeenAt ? now - new Date(device.lastSeenAt).getTime() : null;
  // It talks to the Relay, so silence here says nothing: the Relay's own row tells whether the venue is connected.
  if (device.behindRelay && (seen === null || seen >= ONLINE_MS))
    return <StatusPill tone="info">On the Relay</StatusPill>;
  if (!device.lastSeenAt) return <StatusPill>Paired · not seen yet</StatusPill>;
  const since = now - new Date(device.lastSeenAt).getTime();
  if (since < ONLINE_MS) return <StatusPill tone="success">Online</StatusPill>;
  const days = Math.floor(since / 86_400_000);
  return (
    <StatusPill>{days > 0 ? `Not seen ${days} day${days === 1 ? '' : 's'}` : 'Offline'}</StatusPill>
  );
}

type Filter = 'all' | Device['kind'] | 'printer';

export default function Devices({ loaderData }: Route.ComponentProps) {
  const clockOf = useClockOf();
  const { devices, locations, currentLocationId, now, held, printers } = loaderData;
  const [filter, setFilter] = useState<Filter>('all');
  const live = devices.filter((d) => !d.revokedAt);
  const online = (kind: Device['kind']) =>
    live.filter(
      (d) => d.kind === kind && d.lastSeenAt && now - new Date(d.lastSeenAt).getTime() < ONLINE_MS,
    ).length;
  const detail = (kind: Device['kind']) => {
    const behind = live.filter(
      (d) =>
        d.kind === kind &&
        d.behindRelay &&
        !(d.lastSeenAt && now - new Date(d.lastSeenAt).getTime() < ONLINE_MS),
    ).length;
    return `${online(kind)} online${behind > 0 ? ` · ${behind} on the Relay` : ''}`;
  };
  const count = (kind: Device['kind']) => live.filter((d) => d.kind === kind).length;
  const filters: { value: Filter; label: string; n: number }[] = [
    { value: 'all', label: 'All', n: live.length + printers.length },
    { value: 'terminal', label: 'Terminals', n: count('terminal') },
    { value: 'kds', label: 'Kitchen', n: count('kds') },
    { value: 'relay', label: 'Relays', n: count('relay') },
    { value: 'printer', label: 'Printers', n: printers.length },
  ];
  // Live devices first; revoked ones stay listed below them for the record.
  const shown = devices
    .filter((d) => filter === 'all' || d.kind === filter)
    .toSorted((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt));
  const shownPrinters = filter === 'all' || filter === 'printer' ? printers : [];
  const look = printers.filter(({ p }) => needsLook(p)).length;
  return (
    <>
      <PageHeader
        description="Every tablet, kitchen screen, printer and Relay across your locations."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/devices/updates">
                <Download aria-hidden /> Relay updates
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/devices/printers">
                <Printer aria-hidden /> Printers
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/devices/relay">
                <Server aria-hidden /> Pair a Relay
              </Link>
            </Button>
            <PairDevice locations={locations} currentLocationId={currentLocationId} />
          </>
        }
      />
      {held > 0 ? (
        <Card role="alert" className="flex items-center gap-1.5 border-0 bg-warning-soft p-2.5">
          <TriangleAlert className="size-2.5 shrink-0 text-warning" aria-hidden />
          <p className="flex-1 text-body-lg">
            <strong>
              {held} Relay change{held === 1 ? '' : 's'} could not be applied.
            </strong>{' '}
            Nothing is lost: they wait until the cause is fixed.
          </p>
          <Button variant="outline" asChild>
            <Link to="/devices/sync">Review</Link>
          </Button>
        </Card>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Terminals" value={count('terminal')} detail={detail('terminal')} />
        <StatTile label="Kitchen screens" value={count('kds')} detail={detail('kds')} />
        <StatTile label="Relays" value={count('relay')} detail={detail('relay')} />
        <StatTile
          label="Printers"
          value={printers.length}
          detail={
            look > 0
              ? `${look} need${look === 1 ? 's' : ''} a look`
              : printers.length
                ? 'all fine'
                : 'none set up'
          }
        />
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Show">
        {filters.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => setFilter(f.value)}
            className="h-5 rounded-full border bg-surface px-2 text-body-lg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
          >
            {f.label} <span className="tabular-nums">{f.n}</span>
          </button>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Device</TableHead>
            <TableHead>Location</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Last seen</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length + shownPrinters.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-muted-foreground">
                {filter === 'printer' ? 'No printers set up yet.' : 'No devices paired yet.'}
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((d) => {
            const kind = KIND[d.kind];
            return (
              <TableRow key={d.id}>
                <TableCell className="h-8">
                  <div className="flex items-center gap-1.5">
                    <span className="flex size-4.5 shrink-0 items-center justify-center rounded-md bg-muted">
                      <kind.Icon className="size-2" aria-hidden />
                    </span>
                    <div className="leading-tight">
                      <div className="font-medium">{d.name}</div>
                      <div className="text-body-sm text-muted-foreground">{kind.detail}</div>
                    </div>
                  </div>
                </TableCell>
                <TableCell>{d.locationName}</TableCell>
                <TableCell>{kind.label}</TableCell>
                <TableCell>
                  <DeviceStatus device={d} now={now} />
                </TableCell>
                <TableCell className="tabular-nums">
                  {d.lastSeenAt && !d.behindRelay
                    ? ago(d.lastSeenAt, now, clockOf(d.locationId))
                    : '—'}
                </TableCell>
                <TableCell className="text-right">
                  {d.revokedAt ? null : <RevokeButton device={d} />}
                </TableCell>
              </TableRow>
            );
          })}
          {shownPrinters.map(({ p, place }) => {
            const s = printerStatus(p, place);
            return (
              <TableRow key={p.id}>
                <TableCell className="h-8">
                  <div className="flex items-center gap-1.5">
                    <span className="flex size-4.5 shrink-0 items-center justify-center rounded-md bg-muted">
                      <Printer className="size-2" aria-hidden />
                    </span>
                    <div className="leading-tight">
                      <div className="font-medium">{p.name}</div>
                      <div className="text-body-sm text-muted-foreground">{printsOf(p, place)}</div>
                    </div>
                  </div>
                </TableCell>
                <TableCell>{place.locationName}</TableCell>
                <TableCell>Printer</TableCell>
                <TableCell>
                  <StatusPill tone={s.tone}>{s.label}</StatusPill>
                </TableCell>
                <TableCell className="tabular-nums">
                  {place.relay?.reportedAt
                    ? ago(place.relay.reportedAt, now, clockOf(place.locationId))
                    : '—'}
                </TableCell>
                <TableCell className="text-right">
                  <Button asChild variant="ghost" size="sm" aria-label={`Manage ${p.name}`}>
                    <Link to="/devices/printers">Manage</Link>
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}
