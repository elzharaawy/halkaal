import { REPORTS, reportKeySchema, type ReportKey } from '@tably/domain';
import { Card, CardContent, CardHeader, CardTitle, cn } from '@tably/ui';
import { Activity, Bell, ChartColumn, ChevronRight, Landmark, Package, Star } from 'lucide-react';
import { Link, useFetcher } from 'react-router';
import { fail, PageHeader, usePermissions, type ActionResult } from '../components/bits';
import { api } from '../lib/api.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports';

export const meta: Route.MetaFunction = () => [{ title: 'Reports · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Reports' };

export async function loader({ context }: Route.LoaderArgs) {
  const res = await api<{ keys: ReportKey[] }>(context, '/me/report-favourites');
  return { favourites: res.ok ? res.data.keys : [] };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const key = reportKeySchema.safeParse(form.get('key'));
  if (!key.success) return fail('Unknown report');
  const on = form.get('intent') === 'star';
  const result = await api(context, `/me/report-favourites/${key.data}`, {
    method: on ? 'PUT' : 'DELETE',
  });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

const SECTIONS = [
  { key: 'sales', label: 'Sales', icon: ChartColumn, permission: 'reports:read' },
  { key: 'operations', label: 'Operations', icon: Activity, permission: 'reports:read' },
  { key: 'inventory', label: 'Inventory', icon: Package, permission: 'inventory:view' },
  { key: 'finance', label: 'Finance', icon: Landmark, permission: 'reports:read' },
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
  const perms = usePermissions();
  const starred = new Set<string>(loaderData.favourites);
  const sections = SECTIONS.filter((s) => perms.includes(s.permission));
  const favourites = REPORTS.filter(
    (r) => r.built && starred.has(r.key) && sections.some((s) => s.key === r.section),
  );
  return (
    <div className="grid gap-3">
      <PageHeader description="Sales and operations are near real-time; finance follows the books." />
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
                {REPORTS.filter((r) => r.section === s.key).map((r) => (
                  <ReportCard key={r.key} report={r} starred={starred.has(r.key)} />
                ))}
              </div>
            </section>
          ))}
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Scheduled</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            <div className="flex items-start gap-1.5">
              <span className="grid size-4 shrink-0 place-items-center rounded-md bg-muted">
                <Bell className="size-2" aria-hidden />
              </span>
              <p className="text-body text-muted-foreground">
                No scheduled reports yet. Emailing reports on a schedule comes in a later release.
              </p>
            </div>
            <p className="border-t pt-1.5 text-body-sm text-muted-foreground">
              Each person will get the reports their own role may see, as a CSV with a link to HQ.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
