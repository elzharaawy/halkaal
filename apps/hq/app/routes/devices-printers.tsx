import type { HqPrinters, RelayPrinter } from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  Modal,
  ModalContent,
  ModalTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Plus, Printer } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useFetcher, useRevalidator } from 'react-router';
import {
  fail,
  Field,
  FormError,
  PageHeader,
  TextField,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { DialogButtons } from '../components/money-bar';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { printerStatus, printsOf, type PrinterPlace } from '../lib/printers';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/devices-printers';

export const meta: Route.MetaFunction = () => [{ title: 'Printers · Tably HQ' }];
export const handle: PageHandle = { section: 'Devices', title: 'Printers' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [{ locations }, saved] = await Promise.all([
    apiOrThrow<HqPrinters>(context, '/printers'),
    readLocationId(request),
  ]);
  const here = locations.filter((l) => l.locationId === saved);
  return { places: here.length ? here : locations };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const locationId = text(form, 'locationId');
  const id = text(form, 'printerId');
  if (!ID.test(locationId) || (id && !ID.test(id))) return fail('Something went wrong');
  const all = `/locations/${locationId}/printers`;
  switch (text(form, 'intent')) {
    case 'test':
      return send(context, `${all}/${id}/test`);
    case 'remove':
      return send(context, `${all}/${id}`, undefined, 'DELETE');
    case 'save': {
      const port = Number(text(form, 'port'));
      if (!Number.isInteger(port) || port < 1 || port > 65_535)
        return fail('The port is a number, usually 9100');
      const printer = {
        name: text(form, 'name'),
        host: text(form, 'host'),
        port,
        columns: text(form, 'columns') === '32' ? 32 : 48,
        receipts: form.get('receipts') === 'on',
        stationIds: form.getAll('stationIds').map(String),
      };
      return id
        ? send(context, `${all}/${id}`, printer, 'PUT')
        : send(context, all, printer, 'POST');
    }
    default:
      return fail('Unknown action');
  }
}

function PrinterForm({ place, printer: p }: { place: PrinterPlace; printer?: RelayPrinter }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const key = p?.id ?? `new-${place.locationId}`;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        {p ? (
          <Button size="sm" variant="outline" aria-label={`Edit ${p.name}`}>
            Edit
          </Button>
        ) : (
          <Button aria-label={`Add a printer at ${place.locationName}`}>
            <Plus aria-hidden /> Add a printer
          </Button>
        )}
      </ModalTrigger>
      <ModalContent
        title={p ? `Edit ${p.name}` : 'Add a printer'}
        description={`At ${place.locationName}. A network receipt or kitchen printer (ESC/POS) on the same network as the Relay.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="intent" value="save" />
          <input type="hidden" name="locationId" value={place.locationId} />
          <input type="hidden" name="printerId" value={p?.id ?? ''} />
          <TextField
            id={`name-${key}`}
            name="name"
            label="Name"
            placeholder="e.g. Kitchen printer"
            defaultValue={p?.name}
            maxLength={60}
            required
          />
          <div className="grid items-start gap-2 sm:grid-cols-[1fr_96px]">
            <TextField
              id={`host-${key}`}
              name="host"
              label="Address"
              placeholder="192.168.1.50"
              hint="On the printer's own network page"
              defaultValue={p?.host}
              required
            />
            <TextField
              id={`port-${key}`}
              name="port"
              label="Port"
              inputMode="numeric"
              defaultValue={String(p?.port ?? 9100)}
              required
            />
          </div>
          <Field label="Paper" htmlFor={`paper-${key}`}>
            <select
              id={`paper-${key}`}
              name="columns"
              className={selectClass}
              defaultValue={String(p?.columns ?? 48)}
            >
              <option value="48">80 mm (wide)</option>
              <option value="32">58 mm (narrow)</option>
            </select>
          </Field>
          <fieldset className="grid gap-0.5">
            <legend className="mb-0.5 font-medium">What it prints</legend>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                name="receipts"
                defaultChecked={p?.receipts ?? false}
                className="size-2 accent-primary"
              />
              Receipts
            </label>
            {place.stations.map((s) => (
              <label key={s.id} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  name="stationIds"
                  value={s.id}
                  defaultChecked={p?.stationIds.includes(s.id) ?? false}
                  className="size-2 accent-primary"
                />
                {s.id === 'none' ? s.name : `Kitchen tickets: ${s.name}`}
              </label>
            ))}
          </fieldset>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <DialogButtons busy={fetcher.state !== 'idle'}>
            {p ? 'Save printer' : 'Add printer'}
          </DialogButtons>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

type Command = PrinterPlace['commands'][number];
const DOING = { save: 'Saving', remove: 'Removing', test: 'Test page' } as const;
const DONE = { save: 'Saved', remove: 'Removed', test: 'Test page printed' } as const;

/** What became of the last thing asked of a printer. */
function LastCommand({ command: c, online }: { command: Command; online: boolean }) {
  if (c.status === 'waiting')
    return (
      <p role="status" className="text-body-sm text-info">
        {DOING[c.kind]}: {online ? 'on its way to the Relay…' : 'waits until the Relay is back'}
      </p>
    );
  if (c.status === 'done')
    return (
      <p role="status" className="text-body-sm text-success">
        {DONE[c.kind]}
      </p>
    );
  return (
    <p role="alert" className="text-body-sm text-danger">
      {c.kind === 'test' ? 'Test page not printed' : 'Not saved'}
      {c.detail ? `: ${c.detail}` : ''}
    </p>
  );
}

function Actions({ place, printer: p }: { place: PrinterPlace; printer: RelayPrinter }) {
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';
  const hidden = (intent: string) => (
    <>
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="locationId" value={place.locationId} />
      <input type="hidden" name="printerId" value={p.id} />
    </>
  );
  return (
    <div className="grid justify-items-end gap-0.5">
      <div className="flex justify-end gap-0.5">
        <fetcher.Form method="post">
          {hidden('test')}
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={`Test print on ${p.name}`}
          >
            Test print
          </Button>
        </fetcher.Form>
        <PrinterForm place={place} printer={p} />
        <fetcher.Form method="post">
          {hidden('remove')}
          <Button
            type="submit"
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={`Remove ${p.name}`}
            onClick={(e) => {
              if (!window.confirm(`Remove ${p.name}? What it has not printed yet is dropped.`))
                e.preventDefault();
            }}
          >
            Remove
          </Button>
        </fetcher.Form>
      </div>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
    </div>
  );
}

function Place({ place }: { place: PrinterPlace }) {
  const { relay, printers } = place;
  const online = relay?.online ?? false;
  const last = (id: string) => place.commands.find((c) => c.printerId === id);
  // Asked for and not on the Relay yet, or refused by it.
  const coming = place.commands.filter(
    (c, i, all) =>
      c.kind === 'save' &&
      (c.status === 'waiting' || c.status === 'failed') &&
      !printers.some((p) => p.id === c.printerId) &&
      all.findIndex((x) => x.printerId === c.printerId) === i,
  );
  return (
    <section aria-label={place.locationName} className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <h2 className="text-title-sm font-semibold">{place.locationName}</h2>
          {relay ? (
            <StatusPill tone={online ? 'success' : 'warning'}>
              {online ? 'Relay online' : 'Relay offline'}
            </StatusPill>
          ) : null}
        </div>
        {relay?.manageable ? <PrinterForm place={place} /> : null}
      </div>
      {!relay ? (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-1.5 pt-3">
            <p className="text-muted-foreground">
              Printers print through a Relay, and this location has none. Its tablets print receipts
              with the browser.
            </p>
            <Button asChild variant="outline">
              <Link to="/devices/relay">Pair a Relay</Link>
            </Button>
          </CardContent>
        </Card>
      ) : !relay.manageable ? (
        <Card>
          <CardContent className="pt-3 text-muted-foreground">
            This Relay has not told HQ about its printers yet. If it stays this way its software is
            too old: update it, or set printers up on its own console at the venue.
          </CardContent>
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <Table aria-label={`Printers at ${place.locationName}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Printer</TableHead>
                <TableHead>Prints</TableHead>
                <TableHead>Paper</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {printers.length + coming.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                    No printers yet. Kitchen tickets still show on the kitchen screens.
                  </TableCell>
                </TableRow>
              ) : null}
              {printers.map((p) => {
                const s = printerStatus(p, place);
                const command = last(p.id);
                return (
                  <TableRow key={p.id}>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <span className="flex size-4.5 shrink-0 items-center justify-center rounded-md bg-muted">
                          <Printer className="size-2" aria-hidden />
                        </span>
                        <div className="leading-tight">
                          <div className="font-medium">{p.name}</div>
                          <div className="text-body-sm text-muted-foreground">
                            {p.host}
                            {p.port === 9100 ? '' : `:${p.port}`}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>{printsOf(p, place)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {p.columns >= 48 ? '80 mm' : '58 mm'}
                    </TableCell>
                    <TableCell>
                      <div className="grid justify-items-start gap-0.5 py-0.5">
                        <StatusPill tone={s.tone}>{s.label}</StatusPill>
                        {p.waiting + p.failed > 0 ? (
                          <p className="text-body-sm text-muted-foreground">
                            {[
                              p.waiting ? `${p.waiting} waiting to print` : null,
                              p.failed ? `${p.failed} not printed` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        ) : null}
                        {command ? <LastCommand command={command} online={online} /> : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Actions place={place} printer={p} />
                    </TableCell>
                  </TableRow>
                );
              })}
              {coming.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.printerName}</TableCell>
                  <TableCell />
                  <TableCell />
                  <TableCell>
                    <LastCommand command={c} online={online} />
                  </TableCell>
                  <TableCell />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </section>
  );
}

/** Devices > Printers (rows as in the design's device list): the Relay keeps the printers, HQ asks it for changes. */
export default function PrintersPage({ loaderData }: Route.ComponentProps) {
  const { places } = loaderData;
  const { revalidate } = useRevalidator();
  // Quickly while something is on its way to a Relay that answers.
  const waiting = places.some(
    (p) => p.relay?.online && p.commands.some((c) => c.status === 'waiting'),
  );
  useEffect(() => {
    const timer = window.setInterval(() => void revalidate(), waiting ? 2_000 : 15_000);
    return () => window.clearInterval(timer);
  }, [revalidate, waiting]);
  return (
    <>
      <PageHeader description="Receipt and kitchen printers. The Relay prints on the venue's own network, so printing goes on when the internet is down." />
      {places.map((p) => (
        <Place key={p.locationId} place={p} />
      ))}
    </>
  );
}
