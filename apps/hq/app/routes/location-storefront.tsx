import {
  PICKUP_LEAD_CHOICES,
  TABLE_ORDERS_RELAY_VERSION,
  WEEKDAY_NAMES,
  type StorefrontSettings,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft, ExternalLink, Info, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  PageHeader,
  TextField,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { storefrontUrl } from '../lib/env.server';
import { endsNextDay, hoursRows, newRow, readHours, type HoursRow } from '../lib/storefront-hours';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/location-storefront';

export const meta: Route.MetaFunction = () => [{ title: 'Storefront · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Settings · Locations',
  title: 'Storefront',
  titleFrom: (d) => {
    const s = (d as { settings?: StorefrontSettings } | undefined)?.settings;
    return s ? `Storefront: ${s.locationName}` : null;
  },
};

export async function loader({ params, context }: Route.LoaderArgs) {
  const settings = await apiOrThrow<StorefrontSettings>(
    context,
    `/locations/${params.locationId}/storefront`,
  );
  return { settings, storefrontUrl };
}

export async function action({
  request,
  params,
  context,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const base = `/locations/${params.locationId}/storefront`;
  const intent = text(form, 'intent');
  if (intent === 'hours') {
    const hours = readHours(form);
    if (typeof hours === 'string') return fail(hours);
    return send(context, `${base}/hours`, hours, 'PUT');
  }
  if (intent === 'pickupOrders' || intent === 'tableOrders')
    return send(context, `${base}/switches`, { [intent]: text(form, 'on') === 'yes' }, 'PUT');
  if (intent === 'publish' || intent === 'unpublish')
    return send(context, `${base}/publish`, { published: intent === 'publish' });
  return send(
    context,
    base,
    {
      slug: text(form, 'slug'),
      displayName: text(form, 'displayName'),
      description: text(form, 'description') || null,
      pickupLeadMinutes: Number(text(form, 'pickupLeadMinutes')),
      slotCapacity: Number(text(form, 'slotCapacity')),
      tipsEnabled: text(form, 'tipsEnabled') === 'on',
      contactPhone: text(form, 'contactPhone') || null,
    },
    'PUT',
  );
}

function Saved({ fetcher }: { fetcher: ReturnType<typeof useFetcher<typeof action>> }) {
  return fetcher.data?.ok && fetcher.state === 'idle' ? (
    <span role="status" className="text-body text-success">
      Saved.
    </span>
  ) : null;
}

/** One way of ordering, on or off at once, with who last changed it. */
function OrderSwitch({
  s,
  name,
  label,
  sub,
  canEdit,
}: {
  s: StorefrontSettings;
  name: 'pickupOrders' | 'tableOrders';
  label: string;
  sub: string;
  canEdit: boolean;
}) {
  const fetcher = useFetcher<typeof action>();
  const clock = useClockOf()(s.locationId);
  const sent = fetcher.formData?.get('on');
  const on = sent ? sent === 'yes' : s.storefront![name];
  const last = s.switched[name];
  return (
    <div className="flex items-start gap-1.5">
      <Switch
        id={`sf-${name}`}
        aria-describedby={`sf-${name}-sub`}
        className="mt-0.5"
        checked={on}
        disabled={!canEdit || fetcher.state !== 'idle'}
        onCheckedChange={(next) =>
          void fetcher.submit({ intent: name, on: next ? 'yes' : 'no' }, { method: 'post' })
        }
      />
      <div className="min-w-0">
        <label htmlFor={`sf-${name}`} className="text-body font-medium">
          {label}
        </label>
        <p id={`sf-${name}-sub`} className="text-body-sm text-muted-foreground">
          {sub}
        </p>
        <p className="text-body-sm text-muted-foreground" data-testid={`switched-${name}`}>
          {last
            ? `Turned ${s.storefront![name] ? 'on' : 'off'} by ${last.byName}, ${clock.date(last.at)}`
            : 'Off'}
        </p>
        <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      </div>
    </div>
  );
}

function SwitchesCard({ s, canEdit }: { s: StorefrontSettings; canEdit: boolean }) {
  const f = s.storefront!;
  const note = 'rounded-md px-2 py-1 text-body';
  return (
    <Card role="region" aria-label="What guests can order">
      <CardHeader className="border-b">
        <CardTitle>What guests can order</CardTitle>
        <p className="text-body-sm text-muted-foreground">The page shows the menu either way.</p>
      </CardHeader>
      <CardContent className="grid gap-2 pt-2">
        <div className="grid gap-2 lg:grid-cols-2">
          <OrderSwitch
            s={s}
            name="pickupOrders"
            label="Pickup orders"
            sub="Guests order from anywhere and pay when they pick it up."
            canEdit={canEdit}
          />
          <OrderSwitch
            s={s}
            name="tableOrders"
            label="Table orders"
            sub="Guests scan the code on their table; a waiter accepts each order."
            canEdit={canEdit}
          />
        </div>
        {s.guestsCannotOrder ? (
          <p role="status" className={`${note} bg-warning-soft`}>
            Tably&rsquo;s check against robots is not set up yet, so guests cannot order even when
            this is on.
          </p>
        ) : null}
        {s.oldRelay ? (
          <p role="status" className={`${note} bg-warning-soft`}>
            Table orders need Relay {TABLE_ORDERS_RELAY_VERSION} or newer; this location&rsquo;s is{' '}
            {s.oldRelay}.{' '}
            <Link to="/devices/updates" className="text-primary underline-offset-2 hover:underline">
              Relay updates
            </Link>
          </p>
        ) : null}
        {f.tableOrders ? (
          <p role="status" className={`${note} bg-info-soft`}>
            Print the codes for the tables again: old ones open the menu only.{' '}
            <Link to="/qr-codes" className="text-primary underline-offset-2 hover:underline">
              QR codes
            </Link>
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function PageCard({
  s,
  canEdit,
  siteUrl,
}: {
  s: StorefrontSettings;
  canEdit: boolean;
  siteUrl: string;
}) {
  const fetcher = useFetcher<typeof action>();
  const f = s.storefront;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Page</CardTitle>
      </CardHeader>
      <CardContent>
        <fetcher.Form method="post" className="grid gap-2">
          <fieldset disabled={!canEdit} className="grid gap-2">
            <Field
              label="Web address"
              htmlFor="sf-slug"
              hint="Lower-case letters, digits and hyphens. Changing it breaks links you have shared."
            >
              <div className="flex items-center gap-0.5">
                <span className="text-body text-muted-foreground">{siteUrl}/</span>
                <input
                  id="sf-slug"
                  name="slug"
                  required
                  defaultValue={f?.slug ?? ''}
                  placeholder="nonnas-camden"
                  className="h-4.5 min-w-0 flex-1 rounded-md border border-border bg-surface px-1.5 text-body"
                />
              </div>
            </Field>
            <TextField
              id="sf-name"
              name="displayName"
              label="Name shown"
              required
              maxLength={80}
              defaultValue={f?.displayName ?? s.locationName}
            />
            <Field label="About" htmlFor="sf-about" hint="Plain text; shown under the name.">
              <textarea
                id="sf-about"
                name="description"
                maxLength={400}
                rows={3}
                defaultValue={f?.description ?? ''}
                className="rounded-md border border-border bg-surface px-1.5 py-1 text-body"
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Pickup ready in" htmlFor="sf-lead">
                <select
                  id="sf-lead"
                  name="pickupLeadMinutes"
                  className={selectClass}
                  defaultValue={f?.pickupLeadMinutes ?? 20}
                >
                  {PICKUP_LEAD_CHOICES.map((m) => (
                    <option key={m} value={m}>
                      {m} minutes
                    </option>
                  ))}
                </select>
              </Field>
              <TextField
                id="sf-capacity"
                name="slotCapacity"
                label="Orders per 15 minutes"
                type="number"
                min={1}
                max={100}
                required
                defaultValue={f?.slotCapacity ?? 10}
              />
            </div>
            <TextField
              id="sf-phone"
              name="contactPhone"
              label="Phone shown (optional)"
              maxLength={30}
              defaultValue={f?.contactPhone ?? ''}
            />
            <Field
              label="Tips"
              htmlFor="sf-tips"
              hint="When on, guests see No tip / 15 / 18 / 20% / Custom, like the terminal."
            >
              <select
                id="sf-tips"
                name="tipsEnabled"
                className={selectClass}
                defaultValue={f?.tipsEnabled ? 'on' : 'off'}
              >
                <option value="off">Off</option>
                <option value="on">On</option>
              </select>
            </Field>
          </fieldset>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          {canEdit ? (
            <div className="flex items-center justify-end gap-1">
              <Saved fetcher={fetcher} />
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                Save
              </Button>
            </div>
          ) : null}
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

function HoursCard({ s, canEdit }: { s: StorefrontSettings; canEdit: boolean }) {
  const fetcher = useFetcher<typeof action>();
  const [rows, setRows] = useState(() => hoursRows(s.hours.weekly));
  const update = (key: string, change: Partial<HoursRow>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const addAfter = (row: HoursRow) =>
    setRows((all) => {
      const i = all.findLastIndex((r) => r.weekday === row.weekday);
      return [...all.slice(0, i + 1), newRow(row.weekday), ...all.slice(i + 1)];
    });
  const remove = (key: string) => setRows((all) => all.filter((r) => r.key !== key));
  const inputClass =
    'h-4 w-10 rounded-md border border-border bg-surface px-1 text-body tabular-nums';
  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b">
        <CardTitle>Opening hours</CardTitle>
      </CardHeader>
      <fetcher.Form method="post">
        <input type="hidden" name="intent" value="hours" />
        <fieldset disabled={!canEdit || !s.storefront}>
          <Table aria-label="Opening hours">
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead>Opens</TableHead>
                <TableHead>Closes</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, i) => {
                const day = WEEKDAY_NAMES[r.weekday]!;
                const nth = rows.slice(0, i).filter((x) => x.weekday === r.weekday).length + 1;
                const first = nth === 1;
                const last = rows[i + 1]?.weekday !== r.weekday;
                const label = first ? day : `${day} ${nth}`;
                return (
                  <TableRow key={r.key} className={first ? undefined : 'border-t-0'}>
                    <TableCell>{first ? day : null}</TableCell>
                    <TableCell>
                      <input type="hidden" name="periodWeekday" value={r.weekday} />
                      <input
                        aria-label={`${label} opens`}
                        name="periodOpens"
                        placeholder="Closed"
                        value={r.opens}
                        onChange={(e) => update(r.key, { opens: e.target.value })}
                        className={inputClass}
                      />
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-1">
                        <input
                          aria-label={`${label} closes`}
                          name="periodCloses"
                          value={r.closes}
                          onChange={(e) => update(r.key, { closes: e.target.value })}
                          className={inputClass}
                        />
                        {endsNextDay(r) ? (
                          <span className="text-caption text-muted-foreground">next day</span>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {canEdit && s.storefront ? (
                        <span className="inline-flex gap-0.5">
                          {first ? null : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Remove ${label} hours`}
                              onClick={() => remove(r.key)}
                            >
                              <X aria-hidden />
                            </Button>
                          )}
                          {last ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Add hours on ${day}`}
                              onClick={() => addAfter(r)}
                            >
                              <Plus aria-hidden /> Add hours
                            </Button>
                          ) : null}
                        </span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <CardContent className="grid gap-1.5 pt-2">
            <p className="text-body-sm text-muted-foreground">
              Leave both times blank for a day you are closed. A closing time before the opening
              time is after midnight (18:00 – 02:00); those hours belong to the day you open. Times
              are local to this location.
            </p>
            {s.hours.closedDays.length > 0 ? (
              <ul className="flex flex-wrap gap-1" aria-label="Closed days">
                {s.hours.closedDays.map((d) => (
                  <li key={d}>
                    <label className="flex items-center gap-0.5 rounded-md bg-muted px-1 py-0.5 text-body-sm">
                      <input type="checkbox" name="closedDay" value={d} defaultChecked />
                      Closed {d}
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
            <TextField
              key={s.hours.closedDays.join()}
              id="sf-closed"
              name="addClosedDay"
              label="Add a closed day"
              type="date"
            />
            <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
            {canEdit && s.storefront ? (
              <div className="flex items-center justify-end gap-1">
                <Saved fetcher={fetcher} />
                <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
                  Save hours
                </Button>
              </div>
            ) : null}
          </CardContent>
        </fieldset>
      </fetcher.Form>
    </Card>
  );
}

export default function LocationStorefrontPage({ loaderData }: Route.ComponentProps) {
  const { settings: s, storefrontUrl: siteUrl } = loaderData;
  const canEdit = usePermissions().includes('storefront:manage');
  const publish = useFetcher<typeof action>();
  const f = s.storefront;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Your page for guests: the menu, and what they can order."
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/locations">
                <ArrowLeft aria-hidden /> Locations
              </Link>
            </Button>
            {f?.published ? (
              <Button asChild variant="outline">
                <a href={`${siteUrl}/${f.slug}`} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden /> View page
                </a>
              </Button>
            ) : null}
            {canEdit && f ? (
              <publish.Form method="post">
                <input type="hidden" name="intent" value={f.published ? 'unpublish' : 'publish'} />
                <Button
                  type="submit"
                  variant={f.published ? 'outline' : 'primary'}
                  disabled={publish.state !== 'idle'}
                >
                  {f.published ? 'Unpublish' : 'Publish'}
                </Button>
              </publish.Form>
            ) : null}
          </>
        }
      />
      <FormError message={publish.data && !publish.data.ok ? publish.data.error : null} />
      <p
        role="status"
        className="flex items-start gap-1 rounded-md bg-info-soft px-1.5 py-1 text-body"
      >
        <Info aria-hidden className="mt-0.5 size-2 shrink-0 text-info" />
        {f?.published
          ? `Published at ${siteUrl}/${f.slug}. `
          : 'Not published: guests cannot see this page yet. '}
        Items 86&apos;d on the kitchen display, unavailable here or not shown online are hidden at
        once.
      </p>
      {!s.entitled ? (
        <p role="status" className="rounded-md bg-warning-soft px-1.5 py-1 text-body">
          Your plan does not include the storefront: you can set it up, but publishing needs Pro.{' '}
          <Link to="/settings/plan" className="underline">
            See plans
          </Link>
        </p>
      ) : null}
      {f ? <SwitchesCard s={s} canEdit={canEdit} /> : null}
      <div className="grid items-start gap-2 lg:grid-cols-2">
        <PageCard s={s} canEdit={canEdit} siteUrl={siteUrl} />
        <HoursCard s={s} canEdit={canEdit} />
      </div>
    </div>
  );
}
