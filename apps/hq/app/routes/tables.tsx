import {
  ROOM_BACKGROUND_LABELS,
  ROOM_BACKGROUNDS,
  ROOM_DESCRIPTION_MAX,
  type TablePlan,
} from '@tably/domain';
import {
  Button,
  Card,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  PLAN,
  RoomBackground,
  SegmentedControl,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useFetcher, useRevalidator } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  type ActionResult,
} from '../components/bits';
import { FloorMap, type PlanTable, type Spot } from '../components/floor-map';
import { selectClass } from '../components/po-form';
import { VenueLinkNote } from '../components/venue-link';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { loadVenue } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/tables';

export const meta: Route.MetaFunction = () => [{ title: 'Tables · Tably HQ' }];

export const handle: PageHandle = { section: 'Operations', title: 'Tables' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await loadVenue(request, context);
  const plan = await apiOrThrow<TablePlan>(context, `/locations/${venue.id}/tables`);
  const names = new Intl.Collator('en-US', { numeric: true });
  return {
    venue,
    link: plan.link,
    rooms: plan.rooms,
    tables: plan.tables.toSorted(
      (a, b) => names.compare(a.area, b.area) || names.compare(a.name, b.name),
    ),
  };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const id = text(form, 'id');
  if (!ID.test(id)) return fail('Something went wrong');
  const n = (key: string) => Number(text(form, key));
  const table = () => ({ name: text(form, 'name'), area: text(form, 'area'), seats: n('seats') });
  // `id` is the table's, or for a new table and the areas the location's.
  switch (text(form, 'intent')) {
    case 'add':
      return send(context, `/locations/${id}/tables`, table());
    case 'edit':
      return send(context, `/tables/${id}`, table(), 'PATCH');
    case 'move':
      return send(context, `/tables/${id}`, { posX: n('posX'), posY: n('posY') }, 'PATCH');
    case 'remove':
      return send(context, `/tables/${id}`, { isActive: false }, 'PATCH');
    case 'add-area':
      return send(context, `/locations/${id}/areas`, {
        name: text(form, 'name'),
        tables: n('tables'),
        seats: n('seats'),
        prefix: text(form, 'prefix'),
      });
    case 'rename-area':
      return send(context, `/locations/${id}/areas/rename`, {
        from: text(form, 'area'),
        to: text(form, 'name'),
      });
    case 'room':
      return send(
        context,
        `/locations/${id}/areas/room`,
        {
          area: text(form, 'area'),
          background: text(form, 'background'),
          description: text(form, 'description'),
        },
        'PUT',
      );
    case 'remove-area':
      return send(context, `/locations/${id}/areas/remove`, {
        area: text(form, 'area'),
        moveTo: text(form, 'moveTo') || null,
      });
    default:
      return fail('Something went wrong');
  }
}

type Room = TablePlan['rooms'][number];
type Fetcher = ReturnType<typeof useFetcher<typeof action>>;

/** A dialog's form: hidden intent and id, the fields, what went wrong, Cancel and the button. */
function DialogForm({
  fetcher,
  intent,
  id,
  submit,
  danger = false,
  disabled = false,
  children,
}: {
  fetcher: Fetcher;
  intent: string;
  id: string;
  submit: string;
  danger?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="id" value={id} />
      {children}
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <ModalFooter>
        <ModalClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </ModalClose>
        <Button
          type="submit"
          variant={danger ? 'destructive' : 'primary'}
          disabled={disabled || fetcher.state !== 'idle'}
        >
          {submit}
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}

function TableFields({
  id,
  table,
  area,
  areas,
}: {
  id: string;
  table?: PlanTable;
  area: string;
  areas: string[];
}) {
  return (
    <>
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name or number"
        defaultValue={table?.name}
        maxLength={40}
        required
      />
      <div className="grid grid-cols-2 gap-2">
        <Field label="Area" htmlFor={`${id}-area`}>
          <select id={`${id}-area`} name="area" defaultValue={area} className={selectClass}>
            {areas.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </Field>
        <TextField
          id={`${id}-seats`}
          name="seats"
          label="Seats"
          type="number"
          min={1}
          max={50}
          defaultValue={table?.seats ?? 4}
          required
        />
      </div>
    </>
  );
}

function AddTable({ venueId, area, areas }: { venueId: string; area: string; areas: string[] }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Add table
        </Button>
      </ModalTrigger>
      <ModalContent title="Add a table" description="It takes a free place; drag it to move it.">
        <DialogForm fetcher={fetcher} intent="add" id={venueId} submit="Add table">
          <TableFields id="new-table" area={area} areas={areas} />
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

function EditTable({
  table,
  areas,
  onClose,
}: {
  table: PlanTable;
  areas: string[];
  onClose: () => void;
}) {
  const fetcher = useFetcher<typeof action>();
  const done = fetcher.data?.ok === true;
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  return (
    <Modal open onOpenChange={(o) => (o ? undefined : onClose())}>
      <ModalContent
        title={`Table ${table.name}`}
        description={
          table.openOrderNumber !== null
            ? `Order #${table.openOrderNumber} is open here. It stays on the table whatever you change.`
            : undefined
        }
      >
        <DialogForm fetcher={fetcher} intent="edit" id={table.id} submit="Save table">
          <TableFields id="edit-table" table={table} area={table.area} areas={areas} />
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

function RemoveTable({ table, relay }: { table: PlanTable; relay: boolean }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const busy = table.openOrderNumber !== null;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`Remove table ${table.name}`}>
          <Trash2 aria-hidden />
        </Button>
      </ModalTrigger>
      <ModalContent title={`Remove table ${table.name}`}>
        <DialogForm
          fetcher={fetcher}
          intent="remove"
          id={table.id}
          submit="Remove table"
          danger
          disabled={busy}
        >
          <p className="text-body">
            {busy
              ? `Order #${table.openOrderNumber} is open on this table. Finish or cancel it first.`
              : 'It leaves the floor. Bills and reports from before keep its name.'}
          </p>
          {relay && !busy ? (
            <p className="text-body-sm text-muted-foreground">
              If the Relay has an order open on it that has not reached HQ yet, the table stays on
              the tablets until that bill is closed.
            </p>
          ) : null}
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

function AddArea({ venueId, first }: { venueId: string; first: boolean }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant={first ? 'primary' : 'outline'}>
          <Plus aria-hidden /> Add area
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Add an area"
        description="A part of the floor, like the patio or the bar. It starts with a few tables; add more or remove some later."
      >
        <DialogForm fetcher={fetcher} intent="add-area" id={venueId} submit="Add area">
          <TextField id="area-name" name="name" label="Area name" maxLength={60} required />
          <div className="grid grid-cols-2 gap-2">
            <TextField
              id="area-tables"
              name="tables"
              label="Tables"
              type="number"
              min={1}
              max={30}
              defaultValue={4}
              required
            />
            <TextField
              id="area-seats"
              name="seats"
              label="Seats at each"
              type="number"
              min={1}
              max={50}
              defaultValue={4}
              required
            />
          </div>
          <TextField
            id="area-prefix"
            name="prefix"
            label="Table names start with (optional)"
            hint="P gives P1, P2, P3. Leave it empty for plain numbers; names already in use are skipped."
            maxLength={10}
          />
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

function RenameArea({ venueId, area }: { venueId: string; area: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Rename area</Button>
      </ModalTrigger>
      <ModalContent title={`Rename ${area}`}>
        <DialogForm fetcher={fetcher} intent="rename-area" id={venueId} submit="Rename area">
          <input type="hidden" name="area" value={area} />
          <TextField
            id="rename-area"
            name="name"
            label="Area name"
            defaultValue={area}
            maxLength={60}
            required
          />
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

/** What the area looks like on the floor plan: what stands in it, and a few words. */
function RoomLook({ venueId, area, room }: { venueId: string; area: string; room?: Room }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [background, setBackground] = useState<string>(room?.background ?? 'plain');
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Background</Button>
      </ModalTrigger>
      <ModalContent
        title={`Background of ${area}`}
        description="What the tablets draw behind the tables. It changes no table and no order."
      >
        <DialogForm fetcher={fetcher} intent="room" id={venueId} submit="Save background">
          <input type="hidden" name="area" value={area} />
          <fieldset className="grid grid-cols-2 gap-1 sm:grid-cols-3">
            <legend className="mb-0.5 text-body-sm font-medium">Background</legend>
            {ROOM_BACKGROUNDS.map((key) => (
              <label
                key={key}
                className="grid cursor-pointer content-start gap-0.5 rounded-lg border p-0.5 text-body-sm has-checked:border-primary has-checked:bg-primary-soft has-focus-visible:ring-2 has-focus-visible:ring-primary"
              >
                <span
                  style={{ aspectRatio: `${PLAN.width} / ${PLAN.height}` }}
                  className="relative overflow-hidden rounded-md border bg-surface"
                >
                  <RoomBackground room={key} labels={false} />
                </span>
                <span className="flex items-start gap-0.5">
                  <input
                    type="radio"
                    name="background"
                    value={key}
                    checked={background === key}
                    onChange={() => setBackground(key)}
                    className="mt-0.25 accent-primary"
                  />
                  {ROOM_BACKGROUND_LABELS[key]}
                </span>
              </label>
            ))}
          </fieldset>
          <TextField
            id="room-description"
            name="description"
            label="Short description (optional)"
            hint={`Up to ${ROOM_DESCRIPTION_MAX} characters, shown above the plan. Like "Seats along the window".`}
            defaultValue={room?.description}
            maxLength={ROOM_DESCRIPTION_MAX}
          />
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

function RemoveArea({
  venueId,
  area,
  others,
  tables,
}: {
  venueId: string;
  area: string;
  others: string[];
  tables: PlanTable[];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [moveTo, setMoveTo] = useState(others[0] ?? '');
  const target = others.includes(moveTo) ? moveTo : '';
  const busy = tables.filter((t) => t.openOrderNumber !== null);
  const blocked = target === '' && busy.length > 0;
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">Remove area</Button>
      </ModalTrigger>
      <ModalContent title={`Remove ${area}`}>
        <DialogForm
          fetcher={fetcher}
          intent="remove-area"
          id={venueId}
          submit="Remove area"
          danger
          disabled={blocked}
        >
          <input type="hidden" name="area" value={area} />
          <Field
            label={`Its ${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`}
            htmlFor="area-move"
          >
            <select
              id="area-move"
              name="moveTo"
              value={target}
              onChange={(e) => setMoveTo(e.target.value)}
              className={selectClass}
            >
              {others.map((a) => (
                <option key={a} value={a}>
                  Move to {a}
                </option>
              ))}
              <option value="">Remove too</option>
            </select>
          </Field>
          {blocked ? (
            <p className="text-body">
              {busy.length === 1 ? 'Table' : 'Tables'} {busy.map((t) => t.name).join(', ')}{' '}
              {busy.length === 1 ? 'has' : 'have'} an open order. Finish or cancel it first
              {others.length > 0 ? ', or move the tables' : ''}.
            </p>
          ) : null}
        </DialogForm>
      </ModalContent>
    </Modal>
  );
}

/** A venue's floor: areas and tables, placed as the tablets show them. */
export default function Tables({ loaderData }: Route.ComponentProps) {
  const { venue, link, tables, rooms } = loaderData;
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [close] = useState(() => () => setEditing(null));
  const mover = useFetcher<typeof action>();
  // Where tables were dropped, until the server's answer is in.
  const [moved, setMoved] = useState<Record<string, Spot>>({});
  const [seen, setSeen] = useState(tables);
  if (tables !== seen && mover.state === 'idle') {
    setSeen(tables);
    setMoved({});
  }
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const timer = window.setInterval(() => void revalidate(), 15_000);
    return () => window.clearInterval(timer);
  }, [revalidate]);

  const areas = [...new Set(tables.map((t) => t.area))];
  const area = picked && areas.includes(picked) ? picked : (areas[0] ?? null);
  const shown = tables.filter((t) => t.area === area).map((t) => ({ ...t, ...moved[t.id] }));
  const room = rooms.find((r) => r.area === area);
  const edited = tables.find((t) => t.id === editing);
  const seats = shown.reduce((s, t) => s + t.seats, 0);

  const move = (id: string, to: Spot) => {
    setMoved((m) => ({ ...m, [id]: to }));
    void mover.submit(
      { intent: 'move', id, posX: String(to.posX), posY: String(to.posY) },
      { method: 'post' },
    );
  };

  return (
    <>
      <PageHeader
        description={`The floor at ${venue.name}, as the tablets show it.`}
        actions={
          <>
            <AddArea venueId={venue.id} first={area === null} />
            {area ? <AddTable key={area} venueId={venue.id} area={area} areas={areas} /> : null}
          </>
        }
      />
      <VenueLinkNote link={link} what="Changes" />
      {area === null ? (
        <Card className="p-4 text-center text-muted-foreground">
          No tables yet. Add an area to start the floor plan.
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <SegmentedControl
              label="Areas"
              value={area}
              options={areas.map((a) => ({ value: a, label: a }))}
              onChange={setPicked}
              className="flex-wrap"
            />
            <div className="flex flex-wrap gap-1">
              {/* Starts from what is saved each time another area is picked or somebody changes it. */}
              <RoomLook
                key={`room-${area}-${room?.background}-${room?.description}`}
                venueId={venue.id}
                area={area}
                room={room}
              />
              <RenameArea key={`rename-${area}`} venueId={venue.id} area={area} />
              <RemoveArea
                key={`remove-${area}`}
                venueId={venue.id}
                area={area}
                others={areas.filter((a) => a !== area)}
                tables={shown}
              />
            </div>
          </div>
          {mover.data && !mover.data.ok ? <FormError message={mover.data.error} /> : null}
          <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="grid gap-1">
              {room?.description ? (
                <p className="text-body-sm text-muted-foreground">{room.description}</p>
              ) : null}
              <FloorMap
                tables={shown}
                background={room?.background ?? 'plain'}
                onMove={move}
                onOpen={setEditing}
              />
              <p className="text-body-sm text-muted-foreground">
                Drag a table to move it, or select it and use the arrow keys. Blue tables have an
                open order.
              </p>
            </div>
            <div className="grid gap-1">
              <Table aria-label={`Tables in ${area}`}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Table</TableHead>
                    <TableHead className="text-right">Seats</TableHead>
                    <TableHead>Now</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((t) => (
                    <TableRow key={t.id} data-testid="table-row">
                      <TableCell className="font-medium">{t.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{t.seats}</TableCell>
                      <TableCell>
                        {t.openOrderNumber !== null ? (
                          <StatusPill tone="info">Order #{t.openOrderNumber}</StatusPill>
                        ) : (
                          <StatusPill tone="neutral">Free</StatusPill>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="flex justify-end gap-0.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Edit table ${t.name}`}
                            onClick={() => setEditing(t.id)}
                          >
                            <Pencil aria-hidden />
                          </Button>
                          <RemoveTable table={t} relay={link !== 'cloud'} />
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-body-sm text-muted-foreground">
                {shown.length} {shown.length === 1 ? 'table' : 'tables'}, {seats} seats
              </p>
            </div>
          </div>
        </>
      )}
      {edited ? <EditTable key={edited.id} table={edited} areas={areas} onClose={close} /> : null}
    </>
  );
}
