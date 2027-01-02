import { addDays, CLOSING_DAYS_BACK, type ClosingPlace, type Closings } from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle } from 'lucide-react';
import { Link, redirect, useFetcher, useSearchParams } from 'react-router';
import {
  fail,
  FormError,
  InventoryTabs,
  PageHeader,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { selectClass } from '../components/po-form';
import { SalesMissingText, SignedMoney } from '../components/regular-count';
import { api, apiOrThrow } from '../lib/api.server';
import { dayLabel } from '../lib/timesheets';
import { loadVenueList } from '../lib/venue.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-closing';

export const meta: Route.MetaFunction = () => [{ title: 'Daily closing · Tably HQ' }];
export const handle: PageHandle = { section: 'Inventory', title: 'Daily closing' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { venue } = await loadVenueList(request, context);
  const asked = new URL(request.url).searchParams.get('day') ?? '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? `?day=${asked}` : '';
  return {
    venueName: venue.name,
    closings: await apiOrThrow<Closings>(context, `/locations/${venue.id}/closings${day}`),
  };
}

export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<ActionResult | Response> {
  const form = await request.formData();
  const started = await api<{ id: string }>(
    context,
    `/locations/${String(form.get('locationId'))}/closings`,
    { method: 'POST', body: { placeId: form.get('placeId'), day: form.get('day') } },
  );
  return started.ok
    ? redirect(`/inventory/counts/${started.data.id}`)
    : fail(started.error?.message ?? 'Could not start the closing');
}

const STATUS = {
  open: { tone: 'warning', label: 'Being counted' },
  counted: { tone: 'info', label: 'To review' },
  posted: { tone: 'success', label: 'Posted' },
} as const;

function PlaceAction({
  place,
  locationId,
  day,
  starter,
}: {
  place: ClosingPlace;
  locationId: string;
  day: string;
  starter: ReturnType<typeof useFetcher<typeof action>>;
}) {
  const canCount = usePermissions().includes('inventory:count');
  const { closing, refusal } = place;
  if (closing)
    return (
      <Button asChild variant={closing.status === 'posted' ? 'outline' : 'primary'}>
        <Link
          to={`/inventory/counts/${closing.id}`}
          aria-label={`Open the closing of ${place.name}`}
        >
          {closing.status === 'posted'
            ? 'Open'
            : closing.status === 'counted'
              ? 'Review'
              : 'Continue'}
        </Link>
      </Button>
    );
  if (refusal)
    return (
      <span className="text-body-sm text-muted-foreground">
        {refusal.message}
        {refusal.countId ? (
          <>
            {' '}
            <Link
              to={`/inventory/counts/${refusal.countId}`}
              className="text-primary hover:underline"
            >
              Open it
            </Link>
          </>
        ) : null}
      </span>
    );
  return canCount ? (
    <starter.Form method="post">
      <input type="hidden" name="locationId" value={locationId} />
      <input type="hidden" name="placeId" value={place.placeId} />
      <input type="hidden" name="day" value={day} />
      <Button
        type="submit"
        variant={place.everyDay ? 'primary' : 'outline'}
        disabled={starter.state !== 'idle'}
        aria-label={`Start closing ${place.name}`}
      >
        Start closing
      </Button>
    </starter.Form>
  ) : null;
}

export default function DailyClosing({ loaderData }: Route.ComponentProps) {
  const { closings: c, venueName } = loaderData;
  const clock = useClockOf()(c.locationId);
  const fetcher = useFetcher<typeof action>();
  const [, setParams] = useSearchParams();
  const everyDay = c.places.filter((p) => p.everyDay);
  const posted = c.places.filter((p) => p.closing?.status === 'posted');
  const days = Array.from({ length: CLOSING_DAYS_BACK + 1 }, (_, i) => addDays(c.today, -i));
  const nameOf = (d: string) => `${dayLabel(d)}${d === c.today ? ' (today)' : ''}`;
  const by = (names: string[], at: string | null) => (
    <>
      {names.length ? names.join(', ') : '—'}
      {at ? <div className="text-body-sm text-muted-foreground">{clock.dayTime(at)}</div> : null}
    </>
  );
  return (
    <div className="grid gap-3">
      <PageHeader
        description={`One count per place and day at ${venueName}, checked and posted.`}
        actions={
          <select
            aria-label="Day"
            className={selectClass}
            value={c.day}
            onChange={(e) => setParams(e.target.value === c.today ? {} : { day: e.target.value })}
          >
            {(days.includes(c.day) ? days : [c.day, ...days]).map((d) => (
              <option key={d} value={d}>
                {nameOf(d)}
              </option>
            ))}
          </select>
        }
      />
      <InventoryTabs />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Posted"
          value={`${everyDay.filter((p) => p.closing?.status === 'posted').length} of ${everyDay.length}`}
          detail="Places counted every day"
        />
        <StatTile
          label="To review"
          value={c.places.filter((p) => p.closing?.status === 'counted').length}
          detail="Submitted, not posted yet"
        />
        <StatTile
          label="Net difference"
          value={
            <SignedMoney
              value={posted.reduce((s, p) => s + (p.closing?.differenceMinor ?? 0), 0)}
            />
          }
          detail="Posted for this day"
        />
      </div>
      {c.salesMissing ? (
        <p className="flex items-start gap-1.5 rounded-lg bg-warning-soft p-2 text-body">
          <AlertTriangle className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
          <SalesMissingText missing={c.salesMissing} locationId={c.locationId} />
        </p>
      ) : null}
      <FormError
        message={
          fetcher.data && 'ok' in fetcher.data && !fetcher.data.ok ? fetcher.data.error : null
        }
      />
      <Card>
        <CardHeader>
          <CardTitle>Places</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            What is expected stays hidden until a count is submitted.
            {c.day < c.today ? ` Enter what was there at the end of ${dayLabel(c.day)}.` : ''}
          </p>
        </CardHeader>
        <CardContent>
          <Table aria-label="Places">
            <TableHeader>
              <TableRow>
                <TableHead>Place</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Counted by</TableHead>
                <TableHead>Posted by</TableHead>
                <TableHead className="text-right">Difference</TableHead>
                <TableHead>
                  <span className="sr-only">Action</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.places.map((p) => (
                <TableRow key={p.placeId}>
                  <TableCell>
                    <div className="font-medium">{p.name}</div>
                    <div className="text-body-sm text-muted-foreground">
                      {p.stations.length
                        ? `${p.stations.length === 1 ? 'Station' : 'Stations'}: ${p.stations.join(', ')}`
                        : p.everyDay
                          ? 'Counted every day'
                          : 'Only when you want: nothing is sold from it'}
                    </div>
                  </TableCell>
                  <TableCell>
                    {p.closing ? (
                      <StatusPill tone={STATUS[p.closing.status].tone}>
                        {STATUS[p.closing.status].label}
                      </StatusPill>
                    ) : (
                      <StatusPill tone="neutral">Not counted</StatusPill>
                    )}
                    {p.closing?.salesMayBeMissing ? (
                      <div className="mt-0.5 text-body-sm text-warning">Sales may be missing</div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {by(p.closing?.countedBy ?? [], p.closing?.submittedAt ?? null)}
                  </TableCell>
                  <TableCell>
                    {by(
                      p.closing?.postedByName ? [p.closing.postedByName] : [],
                      p.closing?.postedAt ?? null,
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {p.closing?.differenceMinor == null ? (
                      '—'
                    ) : (
                      <SignedMoney value={p.closing.differenceMinor} />
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <PlaceAction
                      place={p}
                      locationId={c.locationId}
                      day={c.day}
                      starter={fetcher}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Last 14 days</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            A day that was missed can still be closed, until a later count of the same place is
            posted.
          </p>
        </CardHeader>
        <CardContent>
          <Table aria-label="Last 14 days">
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead>Places posted</TableHead>
                <TableHead className="text-right">Net difference</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.recent.map((r) => (
                <TableRow key={r.day}>
                  <TableCell>
                    <Link
                      to={r.day === c.today ? '/inventory/closing' : `?day=${r.day}`}
                      className="hover:underline"
                      aria-current={r.day === c.day || undefined}
                    >
                      {nameOf(r.day)}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <StatusPill
                      tone={r.posted >= r.of ? 'success' : r.posted > 0 ? 'warning' : 'neutral'}
                    >
                      {`${r.posted} of ${r.of}`}
                    </StatusPill>
                  </TableCell>
                  <TableCell className="text-right">
                    <SignedMoney value={r.differenceMinor} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
