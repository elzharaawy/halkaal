import {
  INVENTORY_METHOD_LABEL,
  INVENTORY_METHODS,
  type Business,
  type InventoryMethod,
  type InventoryMethodPage,
  type Location,
  type MethodChangeStatus,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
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
  type BadgeTone,
} from '@tably/ui';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  fail,
  FormError,
  PageHeader,
  SettingsTabs,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { useClock } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/settings-inventory-method';

export const meta: Route.MetaFunction = () => [{ title: 'Inventory method · Tably HQ' }];
export const handle: PageHandle = { section: 'Settings', title: 'Inventory method' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [{ businesses }, { locations }] = await Promise.all([
    apiOrThrow<{ businesses: Business[] }>(context, '/businesses'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
  ]);
  // The business of the selected location, else the first one.
  const saved = await readLocationId(request);
  const businessId = locations.find((l) => l.id === saved)?.businessId ?? locations[0]?.businessId;
  const business = businesses.find((b) => b.id === businessId) ?? businesses[0];
  if (!business) throw new Response('No business found', { status: 404 });
  return {
    businessName: business.name,
    page: await apiOrThrow<InventoryMethodPage>(
      context,
      `/businesses/${business.id}/inventory-method`,
    ),
  };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const id = text(form, 'id');
  if (!ID.test(id)) return fail('Something went wrong');
  return text(form, 'intent') === 'cancel'
    ? send(context, `/inventory-method-changes/${id}/cancel`, {})
    : send(context, `/businesses/${id}/inventory-method/changes`, {
        method: text(form, 'method'),
        firstDay: text(form, 'firstDay'),
      });
}

const ABOUT: Record<InventoryMethod, { when: string; text: string }> = {
  recipe: {
    when: 'When a dish is paid',
    text: 'Each sale books what its recipes use. Needs recipes that are right.',
  },
  simple: {
    when: 'When stock goes to a kitchen',
    text: 'A move from a store to a kitchen is the cost. Sales book none. Needs every move to be logged.',
  },
  audit: {
    when: 'When everything is counted',
    text: 'Opening + received − waste − what is left. Profit and loss shows food cost only after a full count.',
  },
};
const RESULT: Record<MethodChangeStatus, { tone: BadgeTone; label: string }> = {
  scheduled: { tone: 'info', label: 'Under way' },
  applied: { tone: 'success', label: 'Done' },
  cancelled: { tone: 'neutral', label: 'Called off' },
  missed: { tone: 'warning', label: 'Missed: counts were not complete' },
};

const day = (d: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const short = (d: string) => day(d, { month: 'short', day: 'numeric' });
const full = (d: string) => day(d, { month: 'short', day: 'numeric', year: 'numeric' });
const weekday = (d: string) => day(d, { weekday: 'short', month: 'short', day: 'numeric' });
const lastDayOf = (firstDay: string) =>
  new Date(Date.parse(`${firstDay}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** What the change does, in the order it happens. */
function steps(from: InventoryMethod, to: InventoryMethod, firstDay: string): string[] {
  return [
    `Every place of every venue posts its daily closing for ${weekday(lastDayOf(firstDay))}.`,
    to === 'simple'
      ? `On ${short(firstDay)} the stock in the kitchens is booked as cost (Dr 5000-5020, Cr 1200-1220), once.`
      : from === 'simple'
        ? `The stock in the kitchens goes back into stock (Dr 1200-1220, Cr 5000-5020), dated ${short(lastDayOf(firstDay))}, once.`
        : 'The stock keeps its value.',
    to === 'simple'
      ? 'From then on a move from a store to a kitchen is the cost, and sales book none.'
      : to === 'audit'
        ? 'From then on food cost is booked with each full count, and sales book none.'
        : 'From then on each sale books what its recipes use.',
  ];
}

function ChangeMethod({ page }: { page: InventoryMethodPage }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const others = INVENTORY_METHODS.filter((m) => m !== page.method);
  const [to, setTo] = useState<InventoryMethod>(others[0]!);
  const [firstDay, setFirstDay] = useState(page.firstDays[0]!);
  const blocked = to === 'simple' ? page.notReadyForSimple : [];
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>Change the method</Button>
      </ModalTrigger>
      <ModalContent title="Change the inventory method">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="id" value={page.businessId} />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-0.5 text-body font-medium">
              New method
              <select
                name="method"
                className={selectClass}
                value={to}
                onChange={(e) => setTo(e.target.value as InventoryMethod)}
              >
                {others.map((m) => (
                  <option key={m} value={m}>
                    {INVENTORY_METHOD_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-0.5 text-body font-medium">
              From
              <select
                name="firstDay"
                className={selectClass}
                value={firstDay}
                onChange={(e) => setFirstDay(e.target.value)}
              >
                {page.firstDays.map((d) => (
                  <option key={d} value={d}>
                    {day(d, { month: 'long', year: 'numeric' })}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="rounded-lg bg-info-soft p-2 text-body">
            <p className="font-medium">What happens</p>
            <ol className="list-inside list-decimal">
              {steps(page.method, to, firstDay).map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
          {blocked.length ? (
            <div className="grid gap-0.5 rounded-lg bg-warning-soft p-2 text-body">
              <p className="font-medium">Set these up first</p>
              {blocked.map((v) => (
                <p key={v.locationId}>
                  {v.name}: {v.problems.join('. ')}.
                </p>
              ))}
              <Link to="/inventory/places" className="text-primary hover:underline">
                Storage places
              </Link>
            </div>
          ) : to === 'simple' ? (
            <p className="rounded-lg bg-success-soft p-2 text-body">
              Every venue is set up for Simple: deliveries arrive in a store, stations take from
              kitchens.
            </p>
          ) : null}
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={blocked.length > 0 || fetcher.state !== 'idle'}>
              Change on {day(firstDay, { month: 'long', day: 'numeric' })}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

function UnderWay({ change }: { change: NonNullable<InventoryMethodPage['change']> }) {
  const fetcher = useFetcher<typeof action>();
  const clock = useClock();
  const canClose = usePermissions().includes('inventory:closing');
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Change under way: {INVENTORY_METHOD_LABEL[change.from]} →{' '}
          {INVENTORY_METHOD_LABEL[change.to]} on {full(change.firstDay)}
        </CardTitle>
        <p className="text-body-sm text-muted-foreground">
          It happens by itself once every place is closed for {weekday(change.lastDay)}. Asked for
          by {change.byName}, {clock.day(change.createdAt)}.
        </p>
      </CardHeader>
      <CardContent className="grid gap-2">
        {change.locked ? (
          <p className="rounded-lg bg-warning-soft p-2 text-body">
            The month of {short(change.lastDay)} is locked, and stock has to go back into it. Unlock
            it under{' '}
            <Link to="/finance/close" className="text-primary hover:underline">
              Month end
            </Link>
            .
          </p>
        ) : null}
        <Table aria-label="Venues">
          <TableHeader>
            <TableRow>
              <TableHead>Venue</TableHead>
              <TableHead>Closings of {short(change.lastDay)}</TableHead>
              <TableHead>Sales</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {change.venues.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="text-muted-foreground">
                  No venue keeps stock yet, so there is nothing to count. It happens on{' '}
                  {short(change.firstDay)}.
                </TableCell>
              </TableRow>
            ) : null}
            {change.venues.map((v) => (
              <TableRow key={v.locationId}>
                <TableCell>
                  <div className="font-medium">{v.name}</div>
                  {v.over && v.missing.length ? (
                    <div className="text-body-sm text-muted-foreground">
                      {v.missing.join(', ')} {v.missing.length === 1 ? 'is' : 'are'} missing
                    </div>
                  ) : null}
                </TableCell>
                <TableCell>
                  <StatusPill tone={v.posted === v.of ? 'success' : v.over ? 'warning' : 'neutral'}>
                    {`${v.posted} of ${v.of}`}
                  </StatusPill>
                </TableCell>
                <TableCell>
                  {v.relayBehind ? (
                    <StatusPill tone="warning">Relay still sending</StatusPill>
                  ) : v.over ? (
                    <StatusPill tone="success">All in</StatusPill>
                  ) : (
                    <StatusPill tone="neutral">The day is not over</StatusPill>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body-sm text-muted-foreground">
            If this is not complete by {short(change.until)}, the method stays{' '}
            {INVENTORY_METHOD_LABEL[change.from]}.
          </p>
          <div className="flex gap-1">
            {canClose ? (
              <Button asChild variant="outline">
                <Link to="/inventory/closing">Daily closing</Link>
              </Button>
            ) : null}
            <fetcher.Form method="post">
              <input type="hidden" name="intent" value="cancel" />
              <input type="hidden" name="id" value={change.id} />
              <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
                Call it off
              </Button>
            </fetcher.Form>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/** Settings > Inventory method (designs `inventory-method`, `method-change`). */
export default function InventoryMethodSettings({ loaderData }: Route.ComponentProps) {
  const { page, businessName } = loaderData;
  const clock = useClock();
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`When the cost of food reaches the books of ${businessName}. It is one setting for all its venues.`}
        actions={
          page.change ? undefined : (
            <ChangeMethod key={`${page.businessId}:${page.method}`} page={page} />
          )
        }
      />
      <SettingsTabs />
      <ul className="grid gap-2 md:grid-cols-3" aria-label="Methods">
        {INVENTORY_METHODS.map((m) => {
          const inUse = m === page.method;
          return (
            <li
              key={m}
              aria-current={inUse || undefined}
              className={cn(
                'grid content-start gap-0.5 rounded-lg border p-2',
                inUse ? 'border-primary bg-primary-soft' : 'border-border bg-surface',
              )}
            >
              <div className="flex min-h-3 items-center justify-between gap-1">
                <h2 className="text-title-sm">{INVENTORY_METHOD_LABEL[m]}</h2>
                {inUse ? (
                  <StatusPill tone="success">
                    {page.since ? `In use since ${short(page.since)}` : 'In use'}
                  </StatusPill>
                ) : null}
              </div>
              <p className="text-body font-medium">{ABOUT[m].when}</p>
              <p className="text-body-sm text-muted-foreground">{ABOUT[m].text}</p>
            </li>
          );
        })}
      </ul>
      {page.change ? <UnderWay change={page.change} /> : null}
      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            Changes that happened, were called off, or were missed.
          </p>
        </CardHeader>
        <CardContent>
          {page.history.length === 0 ? (
            <p className="text-body text-muted-foreground">The method has never been changed.</p>
          ) : (
            <Table aria-label="History">
              <TableHeader>
                <TableRow>
                  <TableHead>Change</TableHead>
                  <TableHead>First day</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead>By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.history.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>
                      {INVENTORY_METHOD_LABEL[h.from]} → {INVENTORY_METHOD_LABEL[h.to]}
                    </TableCell>
                    <TableCell>{full(h.firstDay)}</TableCell>
                    <TableCell>
                      <StatusPill tone={RESULT[h.status].tone}>{RESULT[h.status].label}</StatusPill>
                      {h.endedByName && h.endedAt ? (
                        <div className="text-body-sm text-muted-foreground">
                          {h.endedByName}, {clock.day(h.endedAt)}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {h.byName}, {clock.day(h.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
