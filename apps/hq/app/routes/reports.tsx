import {
  canOpenReport,
  REPORTS,
  reportKeySchema,
  type Location,
  type ReportKey,
  type ReportSchedules,
} from '@tably/domain';
import { Button, cn } from '@tably/ui';
import {
  Activity,
  Bell,
  ChartColumn,
  ChevronRight,
  Landmark,
  Package,
  Star,
  Users,
} from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import { fail, PageHeader, useViewer, type ActionResult } from '../components/bits';
import { ScheduleDialog, ScheduledPanel } from '../components/report-schedules';
import { api, apiOrThrow } from '../lib/api.server';
import { send, text } from '../lib/bank.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports';

export const meta: Route.MetaFunction = () => [{ title: 'Reports · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Reports' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const [res, { locations }, saved] = await Promise.all([
    api<{ keys: ReportKey[] }>(context, '/me/report-favourites'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    readLocationId(request),
  ]);
  // Schedules belong to the business of the selected location.
  const anchor = locations.find((l) => l.id === saved) ?? locations[0];
  const schedules = anchor
    ? await api<ReportSchedules>(context, `/businesses/${anchor.businessId}/report-schedules`)
    : null;
  return {
    favourites: res.ok ? res.data.keys : [],
    scheduling:
      anchor && schedules?.ok
        ? {
            ...schedules.data,
            businessId: anchor.businessId,
            locations: locations
              .filter((l) => l.businessId === anchor.businessId && l.kind === 'venue')
              .map((l) => ({ id: l.id, name: l.name })),
          }
        : null,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const intent = form.getAll('intent').at(-1);
  if (intent === 'schedule' || intent === 'unschedule') {
    const id = text(form, 'id');
    if (id && !/^[0-9a-f-]{36}$/.test(id)) return fail('Something went wrong');
    if (intent === 'unschedule')
      return send(context, `/report-schedules/${id}`, undefined, 'DELETE');
    const membershipIds = form.getAll('membershipId').map(String);
    if (membershipIds.length === 0) return fail('Choose who gets it');
    const cadence = text(form, 'cadence');
    const body = {
      reportKey: text(form, 'reportKey'),
      locationId: text(form, 'locationId') || null,
      cadence,
      weekday: cadence === 'weekly' ? Number(text(form, 'weekday')) : null,
      minuteOfDay: Number(text(form, 'minuteOfDay')),
      covers: text(form, 'covers'),
      membershipIds,
    };
    return id
      ? send(context, `/report-schedules/${id}`, body, 'PUT')
      : send(context, `/businesses/${text(form, 'businessId')}/report-schedules`, body);
  }
  const key = reportKeySchema.safeParse(form.get('key'));
  if (!key.success) return fail('Unknown report');
  const on = form.get('intent') === 'star';
  const result = await api(context, `/me/report-favourites/${key.data}`, {
    method: on ? 'PUT' : 'DELETE',
  });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

const SECTIONS = [
  { key: 'sales', label: 'Sales', icon: ChartColumn },
  { key: 'operations', label: 'Operations', icon: Activity },
  { key: 'inventory', label: 'Inventory', icon: Package },
  { key: 'staff', label: 'Staff', icon: Users },
  { key: 'finance', label: 'Finance', icon: Landmark },
] as const;

type Report = (typeof REPORTS)[number];

function ReportCard({ report, starred }: { report: Report; starred: boolean }) {
  const fetcher = useFetcher();
  // Show the new state while the star is saved.
  const on = fetcher.formData ? fetcher.formData.get('intent') === 'star' : starred;
  const body = (
    <div className="grid min-w-0 gap-0.5">
      <span className="font-semibold">{report.name}</span>
      <span className="text-body-sm text-muted-foreground">
        {report.built ? report.sub : `${report.sub} · later`}
      </span>
    </div>
  );
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 rounded-lg border bg-surface px-2 py-1.5',
        on && report.built && 'border-primary',
        !report.built && 'opacity-60',
      )}
    >
      {report.built ? (
        <Link to={report.path} className="grow hover:underline">
          {body}
        </Link>
      ) : (
        <div className="grow">{body}</div>
      )}
      {report.built ? (
        <fetcher.Form method="post">
          <input type="hidden" name="key" value={report.key} />
          <input type="hidden" name="intent" value={on ? 'unstar' : 'star'} />
          <button
            type="submit"
            aria-pressed={on}
            aria-label={
              on ? `Remove ${report.name} from favourites` : `Add ${report.name} to favourites`
            }
            className="grid size-4 place-items-center rounded-md hover:bg-muted"
          >
            <Star
              className={cn('size-2', on ? 'fill-warning text-warning' : 'text-muted-foreground')}
              aria-hidden
            />
          </button>
        </fetcher.Form>
      ) : (
        <ChevronRight className="size-2 text-muted-foreground" aria-hidden />
      )}
    </div>
  );
}

export default function ReportsHub({ loaderData }: Route.ComponentProps) {
  const viewer = useViewer();
  // Only what this person can open: a finance card must not lead a manager to a refusal.
  const reports = REPORTS.filter((r) => canOpenReport(r.key, viewer));
  const starred = new Set<string>(loaderData.favourites);
  const sections = SECTIONS.filter((s) => reports.some((r) => r.section === s.key));
  const favourites = reports.filter((r) => r.built && starred.has(r.key));
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Sales and operations are near real-time; finance follows the books."
        actions={
          loaderData.scheduling && loaderData.scheduling.people.length > 0 ? (
            <ScheduleDialog data={loaderData.scheduling}>
              <Button variant="outline">
                <Bell aria-hidden /> Schedule
              </Button>
            </ScheduleDialog>
          ) : undefined
        }
      />
      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid gap-2.5">
          {favourites.length ? (
            <section className="grid gap-1" aria-label="Favourites">
              <h2 className="flex items-center gap-1 font-semibold">
                <Star className="size-2.5 fill-warning text-warning" aria-hidden /> Favourites
              </h2>
              <div className="flex flex-wrap gap-1">
                {favourites.map((r) => (
                  <Link
                    key={r.key}
                    to={r.path}
                    className="rounded-full border bg-surface px-2 py-0.5 text-body hover:bg-muted"
                  >
                    {r.name}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
          {sections.map((s) => (
            <section key={s.key} className="grid gap-1" aria-label={s.label}>
              <h2 className="flex items-center gap-1 font-semibold">
                <s.icon className="size-2.5" aria-hidden /> {s.label}
              </h2>
              <div className="grid gap-1.5 md:grid-cols-2 xl:grid-cols-3">
                {reports
                  .filter((r) => r.section === s.key)
                  .map((r) => (
                    <ReportCard key={r.key} report={r} starred={starred.has(r.key)} />
                  ))}
              </div>
            </section>
          ))}
        </div>
        {loaderData.scheduling ? <ScheduledPanel data={loaderData.scheduling} /> : null}
      </div>
    </div>
  );
}
