import {
  minuteLabel,
  parseMinute,
  PICKUP_LEAD_CHOICES,
  STOREFRONT_WEEKDAYS,
  WEEKDAY_NAMES,
  type OpeningPeriod,
  type StorefrontSettings,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft, ExternalLink, Info } from 'lucide-react';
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
import { selectClass } from '../components/po-form';
import { apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { storefrontUrl } from '../lib/env.server';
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

/** Reads the hours table: one period a day ("Closed" when both times are blank) and the closed days. */
function readHours(form: FormData): { weekly: OpeningPeriod[]; closedDays: string[] } | string {
  const weekly: OpeningPeriod[] = [];
  for (const weekday of STOREFRONT_WEEKDAYS) {
    const opens = text(form, `opens-${weekday}`);
    const closes = text(form, `closes-${weekday}`);
    if (!opens && !closes) continue;
    const o = parseMinute(opens);
    const c = parseMinute(closes);
    if (o === null || c === null || c <= o)
      return `Check ${WEEKDAY_NAMES[weekday]}: type times like 11:30 and 22:00, closing after opening`;
    weekly.push({ weekday, opensMinute: o, closesMinute: c });
  }
  const closedDays = form
    .getAll('closedDay')
    .map((d) => String(d).trim())
    .filter(Boolean);
  const added = text(form, 'addClosedDay');
  if (added && !closedDays.includes(added)) closedDays.push(added);
  return { weekly, closedDays: closedDays.sort() };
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
  const byDay = new Map(s.hours.weekly.map((p) => [p.weekday, p]));
  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b">
        <CardTitle>Opening hours for pickup</CardTitle>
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
              </TableRow>
            </TableHeader>
            <TableBody>
              {STOREFRONT_WEEKDAYS.map((d) => {
                const p = byDay.get(d);
                return (
                  <TableRow key={d}>
                    <TableCell>{WEEKDAY_NAMES[d]}</TableCell>
                    <TableCell>
                      <input
                        aria-label={`${WEEKDAY_NAMES[d]} opens`}
                        name={`opens-${d}`}
                        placeholder="Closed"
                        defaultValue={p ? minuteLabel(p.opensMinute) : ''}
                        className="h-4 w-10 rounded-md border border-border bg-surface px-1 text-body tabular-nums"
                      />
                    </TableCell>
                    <TableCell>
                      <input
                        aria-label={`${WEEKDAY_NAMES[d]} closes`}
                        name={`closes-${d}`}
                        defaultValue={p ? minuteLabel(p.closesMinute) : ''}
                        className="h-4 w-10 rounded-md border border-border bg-surface px-1 text-body tabular-nums"
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <CardContent className="grid gap-1.5 pt-2">
            <p className="text-body-sm text-muted-foreground">
              Leave both times blank for a day you are closed. Times are local to this location.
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
        description="Your page for guests to see the menu and order for pickup."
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
      <div className="grid items-start gap-2 lg:grid-cols-2">
        <PageCard s={s} canEdit={canEdit} siteUrl={siteUrl} />
        <HoursCard s={s} canEdit={canEdit} />
      </div>
    </div>
  );
}
