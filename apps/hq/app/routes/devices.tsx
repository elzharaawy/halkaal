import type { Device, Location } from '@tably/domain';
import {
  Button,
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
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Plus } from 'lucide-react';
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { Route } from './+types/devices';

export const meta: Route.MetaFunction = () => [{ title: 'Devices · Tably HQ' }];

export async function loader({ request, context }: Route.LoaderArgs) {
  const [locs, devices, saved] = await Promise.all([
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    apiOrThrow<{ devices: Device[] }>(context, '/devices'),
    readLocationId(request),
  ]);
  const currentLocationId =
    locs.locations.length === 1
      ? locs.locations[0]!.id
      : locs.locations.some((l) => l.id === saved)
        ? saved
        : null;
  return {
    locations: locs.locations,
    currentLocationId,
    devices: devices.devices.filter(
      (d) => !currentLocationId || d.locationId === currentLocationId,
    ),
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
              Expires at{' '}
              {new Date(pairing.expiresAt).toLocaleTimeString('en-GB', {
                hour: '2-digit',
                minute: '2-digit',
              })}
              .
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
          if (!window.confirm(`Revoke ${device.name}? It will be signed out immediately.`))
            e.preventDefault();
        }}
      >
        Revoke
      </Button>
    </fetcher.Form>
  );
}

export default function Devices({ loaderData }: Route.ComponentProps) {
  const { devices, locations, currentLocationId } = loaderData;
  return (
    <>
      <PageHeader
        title="Devices"
        description="Terminals and kitchen displays paired to your locations."
        actions={<PairDevice locations={locations} currentLocationId={currentLocationId} />}
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Location</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {devices.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground">
                No devices paired yet.
              </TableCell>
            </TableRow>
          ) : null}
          {devices.map((d) => (
            <TableRow key={d.id}>
              <TableCell className="font-medium">{d.name}</TableCell>
              <TableCell>{d.kind === 'kds' ? 'Kitchen display' : 'Terminal'}</TableCell>
              <TableCell>{d.locationName}</TableCell>
              <TableCell>
                {d.revokedAt ? (
                  <StatusPill tone="danger">Revoked</StatusPill>
                ) : (
                  <StatusPill tone="success">Paired</StatusPill>
                )}
              </TableCell>
              <TableCell className="text-right">
                {d.revokedAt ? null : <RevokeButton device={d} />}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
