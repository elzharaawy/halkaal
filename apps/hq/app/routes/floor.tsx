import {
  courseName,
  minutesSince,
  TABLE_STATE_LABELS,
  TABLE_STATES,
  tableState,
  type LiveFloor,
  type LiveFloorTable,
  type TableState,
} from '@tably/domain';
import {
  Button,
  Card,
  cn,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  SegmentedControl,
  StatusPill,
  tableStateLook,
  type BadgeTone,
} from '@tably/ui';
import { WifiOff } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useFetcher, useRevalidator, useSearchParams } from 'react-router';
import { Field, FormError, fail, useDialogState, usePermissions } from '../components/bits';
import type { ActionResult } from '../components/bits';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { formatMoney } from '../lib/money';
import { loadVenue } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/floor';

export const meta: Route.MetaFunction = () => [{ title: 'Live floor · Tably HQ' }];
export const handle: PageHandle = { section: 'Operations', title: 'Live floor' };

const POLL_MS = 10_000;
const ALL = 'all';

export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await loadVenue(request, context);
  const floor = await apiOrThrow<LiveFloor>(context, `/locations/${venue.id}/live-floor`);
  const names = new Intl.Collator('en-US', { numeric: true });
  return {
    venue,
    floor: {
      ...floor,
      tables: floor.tables.toSorted(
        (a, b) => names.compare(a.area, b.area) || names.compare(a.name, b.name),
      ),
    },
    now: Date.now(),
  };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const [orderId, tableId] = [text(form, 'orderId'), text(form, 'tableId')];
  const version = Number(text(form, 'version'));
  if (!ID.test(orderId) || !Number.isInteger(version)) return fail('Something went wrong');
  if (!ID.test(tableId)) return fail('Choose a table');
  return send(context, `/orders/${orderId}/move`, { tableId, version });
}

const TONES: Record<TableState, BadgeTone> = {
  available: 'neutral',
  seated: 'info',
  ordered: 'success',
  bill: 'warning',
  long: 'danger',
};
type Order = NonNullable<LiveFloorTable['order']>;

function Floor({
  area,
  tables,
  now,
  picked,
  onPick,
}: {
  area: string;
  tables: LiveFloorTable[];
  now: number;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <section
      aria-label={area}
      className="relative aspect-[4/3] w-full overflow-hidden bg-[radial-gradient(var(--tably-border)_1.5px,transparent_1.5px)] bg-size-[24px_24px]"
    >
      {tables.map((t) => {
        const o = t.order;
        const state = tableState(o, now);
        return (
          <button
            key={t.id}
            type="button"
            style={{ left: `${t.posX}%`, top: `${t.posY}%` }}
            aria-pressed={picked === t.id}
            aria-label={
              o
                ? `Table ${t.name}, ${TABLE_STATE_LABELS[state]}, ${o.covers} ${o.covers === 1 ? 'cover' : 'covers'}, ${minutesSince(o.openedAt, now)} minutes`
                : `Table ${t.name}, Available, ${t.seats} seats`
            }
            onClick={() => onPick(t.id)}
            className={cn(
              'absolute flex -translate-x-1/2 flex-col items-center justify-center border-2 transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
              t.seats <= 2
                ? 'size-8 rounded-full'
                : t.seats >= 6
                  ? 'h-8 w-15 rounded-lg'
                  : 'size-8 rounded-lg',
              tableStateLook[state].box,
              picked === t.id && 'border-foreground',
            )}
          >
            <span className="max-w-full truncate px-0.5 text-body font-semibold">{t.name}</span>
            <span className="text-caption tabular-nums text-muted-foreground">
              {o ? `${o.covers} · ${minutesSince(o.openedAt, now)}m` : t.seats}
            </span>
          </button>
        );
      })}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function MoveOrder({
  table,
  order,
  free,
}: {
  table: LiveFloorTable;
  order: Order;
  free: LiveFloorTable[];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline" className="flex-1">
          Move
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Move table ${table.name}`}
        description={`Order #${order.orderNumber} goes to the table you choose, with everything on it. The tablets and the kitchen screens show the new table within seconds; tickets already printed keep the old one.`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="orderId" value={order.id} />
          <input type="hidden" name="version" value={order.version} />
          <Field label="Free table" htmlFor="move-to">
            <select id="move-to" name="tableId" className={selectClass} required>
              {free.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {t.area} · {t.seats} seats
                </option>
              ))}
            </select>
          </Field>
          {free.length === 0 ? <p className="text-body">No table is free right now.</p> : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline">Cancel</Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle' || free.length === 0}>
              {fetcher.state !== 'idle' ? 'Moving…' : 'Move order'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function TablePanel({
  table: t,
  floor,
  now,
  timezone,
}: {
  table: LiveFloorTable;
  floor: LiveFloor;
  now: number;
  timezone: string;
}) {
  const permissions = usePermissions();
  const [params] = useSearchParams();
  const o = t.order;
  const state = tableState(o, now);
  const at = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  const query = new URLSearchParams(params);
  if (o) query.set('order', o.id);
  return (
    <>
      <div className="flex items-center justify-between gap-1">
        <h2 className="text-title-sm font-semibold">Table {t.name}</h2>
        <StatusPill tone={TONES[state]}>{TABLE_STATE_LABELS[state]}</StatusPill>
      </div>
      {!o ? (
        <p className="text-body text-muted-foreground">
          Free · {t.seats} {t.seats === 1 ? 'seat' : 'seats'} · {t.area}
        </p>
      ) : (
        <>
          <dl className="grid gap-1.5 text-body">
            <Fact label="Server">{o.serverName ?? o.openedByName ?? '–'}</Fact>
            <Fact label="Covers">{o.covers}</Fact>
            <Fact label="Seated">
              {at(o.openedAt)} · {minutesSince(o.openedAt, now)} min
            </Fact>
            <Fact label="Course">
              {o.fired
                ? `${courseName(floor.courseNames, o.fired.course)} fired ${at(o.fired.at)}`
                : 'Nothing sent yet'}
            </Fact>
            {o.billRequestedAt ? (
              <Fact label="Bill requested">
                {at(o.billRequestedAt)} · {minutesSince(o.billRequestedAt, now)} min ago
              </Fact>
            ) : null}
          </dl>
          {o.lines.length > 0 ? (
            <ul className="grid gap-1.5 border-t pt-2 text-body" aria-label="Items">
              {o.lines.map((l) => (
                <li key={l.id} className="flex justify-between gap-2">
                  <span className="min-w-0 text-muted-foreground">
                    {l.quantity}× {l.name}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 tabular-nums text-muted-foreground',
                      l.stage === 'cooking' && 'font-medium text-warning',
                    )}
                  >
                    {l.stage === 'held'
                      ? `Held · course ${l.course}`
                      : l.stage === 'ready'
                        ? 'Ready'
                        : `Cooking ${l.since ? minutesSince(l.since, now) : 0}m`}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="flex justify-between gap-2 border-t pt-2 text-body-lg font-semibold tabular-nums">
            Running total <span>{formatMoney(o.totalMinor)}</span>
          </p>
          <div className="mt-auto grid gap-1 pt-2">
            {floor.link === 'cloud' ? null : (
              <p className="text-body-sm text-muted-foreground">
                This location runs on its Relay, so HQ can only look: an order cannot be moved from
                here.
              </p>
            )}
            <div className="flex gap-1">
              {floor.link === 'cloud' && permissions.includes('pos:use') ? (
                <MoveOrder
                  key={o.id}
                  table={t}
                  order={o}
                  free={floor.tables.filter((x) => !x.order && x.isActive)}
                />
              ) : (
                <Button variant="outline" className="flex-1" disabled>
                  Move
                </Button>
              )}
              <Button asChild className="flex-1">
                <Link to={`?${query.toString()}`} preventScrollReset>
                  Open order
                </Link>
              </Button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** What is happening at every table of the venue now (design `Live Monitor – Floor`). */
export default function LiveFloorPage({ loaderData }: Route.ComponentProps) {
  const { venue, floor, now } = loaderData;
  const permissions = usePermissions();
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const timer = window.setInterval(() => void revalidate(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [revalidate]);
  const [area, setArea] = useState(ALL);
  const [picked, setPicked] = useState<string | null>(null);

  const areas = [...new Set(floor.tables.map((t) => t.area))];
  const current = areas.includes(area) ? area : ALL;
  const shown = current === ALL ? areas : [current];
  const table = floor.tables.find((t) => t.id === picked && shown.includes(t.area)) ?? null;
  const seated = floor.tables.flatMap((t) => (t.order ? [t.order] : []));
  const covers = seated.reduce((n, o) => n + o.covers, 0);
  const bills = seated.filter((o) => o.billRequestedAt).length;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-body-lg text-muted-foreground tabular-nums">
          {seated.length} of {floor.tables.length} tables seated · {covers}{' '}
          {covers === 1 ? 'cover' : 'covers'}
          {floor.averageTurnMinutes === null
            ? ''
            : ` · average turn today ${floor.averageTurnMinutes} min`}{' '}
          · {bills} {bills === 1 ? 'table' : 'tables'} waiting on bill
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {areas.length > 1 ? (
            <SegmentedControl
              label="Areas"
              value={current}
              onChange={setArea}
              options={[
                ...areas.map((a) => ({ value: a, label: a })),
                { value: ALL, label: 'All' },
              ]}
            />
          ) : null}
          {permissions.includes('location:manage') ? (
            <Button asChild variant="outline">
              <Link to="/tables">Edit floor plan</Link>
            </Button>
          ) : null}
        </div>
      </div>
      {floor.link === 'relay_offline' ? (
        <p
          role="status"
          className="flex items-center gap-1 rounded-md bg-warning-soft px-2 py-1 text-body"
        >
          <WifiOff className="size-2.5 shrink-0 text-warning" aria-hidden />
          The Relay of {venue.name} is offline: this is how the floor stood when it last reported.
        </p>
      ) : null}
      <div className="grid items-stretch gap-2 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="overflow-hidden p-0">
          <ul className="flex flex-wrap gap-2 border-b px-2.5 py-1.5 text-body-sm text-muted-foreground">
            {TABLE_STATES.map((s) => (
              <li key={s} className="flex items-center gap-1">
                <span
                  aria-hidden
                  className={cn('size-2 rounded-sm border-2', tableStateLook[s].box)}
                />
                {TABLE_STATE_LABELS[s]}
              </li>
            ))}
          </ul>
          {floor.tables.length === 0 ? (
            <p className="p-3 text-body text-muted-foreground">
              No tables yet. Add them under Operations, Tables.
            </p>
          ) : null}
          {shown.map((a) => (
            <div key={a} className="border-b last:border-b-0">
              {shown.length > 1 ? (
                <h2 className="px-2.5 pt-1.5 text-body font-semibold">{a}</h2>
              ) : null}
              <Floor
                area={a}
                tables={floor.tables.filter((t) => t.area === a)}
                now={now}
                picked={table?.id ?? null}
                onPick={setPicked}
              />
            </div>
          ))}
        </Card>
        <Card
          role="region"
          aria-label="Table"
          className="flex min-h-40 flex-col gap-2 self-start p-2.5 lg:sticky lg:top-2 lg:min-h-65"
        >
          {table ? (
            <TablePanel table={table} floor={floor} now={now} timezone={venue.timezone} />
          ) : (
            <p className="m-auto text-center text-body text-muted-foreground">
              Choose a table to see its order.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
