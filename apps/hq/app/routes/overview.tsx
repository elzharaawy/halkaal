import {
  canOpenPage,
  DASHBOARD_RANGES,
  formatQuantity,
  hqPage,
  type Dashboard,
  type DashboardRange,
  type Location,
  type RelayLocationStatus,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  SegmentedControl,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import {
  Check,
  Circle,
  CloudOff,
  Download,
  Moon,
  Package,
  Receipt,
  Server,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import {
  Form,
  Link,
  redirect,
  useNavigate,
  useRevalidator,
  useRouteLoaderData,
} from 'react-router';
import { useViewer } from '../components/bits';
import { SalesByHour, TrendLine } from '../components/dashboard-chart';
import { selectClass } from '../components/po-form';
import { ago, RELAY_STATE, useLatestRelayStatus } from '../components/relay-status';
import { useClockOf } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import {
  comparedWith,
  comparisonNote,
  DASHBOARD_RANGE_LABELS,
  isOneDay,
  longDay,
  noSales,
  NOTHING_SET_UP,
  reportQuery,
  SETUP_TEXT,
  setupProgress,
  venueTime,
} from '../lib/dashboard';
import { formatMoney } from '../lib/money';
import { change, changeLabel, daysLabel, salesMoney } from '../lib/sales-report';
import { readLocationId } from '../lib/session.server';
import type { loader as layoutLoader, PageHandle } from './app-layout';
import type { Route } from './+types/overview';

export const meta: Route.MetaFunction = () => [{ title: 'Dashboard · Tably HQ' }];

export const handle: PageHandle = { section: 'Operations', title: 'Dashboard' };

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

export async function loader({ request, context }: Route.LoaderArgs) {
  const q = new URL(request.url).searchParams;
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  // The location the sidebar shows; a head office sells nothing, so it shows the whole business.
  const chosen = locations.length === 1 ? locations[0] : locations.find((l) => l.id === saved);
  const anchor = chosen ?? locations[0];
  if (!anchor) return { dashboard: null, locationId: null };
  const locationId = chosen?.kind === 'venue' ? chosen.id : null;

  const range = DASHBOARD_RANGES.find((r) => r === q.get('range')) ?? 'today';
  const api = new URLSearchParams({ range });
  if (locationId) api.set('locationId', locationId);
  if (range === 'custom') {
    const [from, to] = [q.get('from'), q.get('to')];
    if (!isDay(from) || !isDay(to)) return redirect('/');
    api.set('from', from <= to ? from : to);
    api.set('to', from <= to ? to : from);
  }
  const dashboard = await apiOrThrow<Dashboard>(
    context,
    `/businesses/${anchor.businessId}/dashboard?${api.toString()}`,
  );
  return { dashboard, locationId };
}

/** Fresh figures every minute while somebody is looking. */
function useEveryMinute() {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void revalidate();
    }, 60_000);
    return () => clearInterval(t);
  }, [revalidate]);
}

export default function DashboardPage({ loaderData }: Route.ComponentProps) {
  const { dashboard: d, locationId } = loaderData;
  const layout = useRouteLoaderData<typeof layoutLoader>('routes/app-layout');
  const relays = useLatestRelayStatus(layout?.relayStatus ?? { relays: [], now: 0 });
  useEveryMinute();
  if (!d) return <GettingStarted steps={NOTHING_SET_UP} />;

  const none = noSales(d);
  const query = reportQuery(d, locationId);
  const side = (
    <>
      <RelayStatus dashboard={d} relays={relays.relays} now={relays.now} />
      {d.lowStock ? <LowStock dashboard={d} stock={d.lowStock} /> : null}
    </>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
      <Heading
        dashboard={d}
        exportHref={d.sales ? `/reports/sales/export?${query}` : null}
        quiet={none !== null}
      />
      {d.offline.map((o) => (
        <p
          key={o.locationId}
          role="status"
          className="flex items-start gap-1.5 rounded-lg bg-warning-soft p-2 text-body text-foreground"
        >
          <CloudOff className="mt-0.25 size-2.25 shrink-0 text-warning" aria-hidden />
          <span>
            <strong>{o.name}&rsquo;s Relay is offline.</strong>{' '}
            {o.lastSyncAt
              ? `Last synced ${venueTime(o.lastSyncAt, d.now, o.timezone)}, so its figures stop there.`
              : 'It has not synced yet, so nothing from it is shown.'}{' '}
            The venue can keep taking orders and payments; they arrive when the Relay reconnects.
          </span>
        </p>
      ))}
      {d.setup ? <GettingStarted steps={d.setup} /> : null}
      <Tiles dashboard={d} quiet={none !== null} />
      {d.sales ? (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-2.5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
            <Card>
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-1">
                <CardTitle>Sales by hour</CardTitle>
                <span className="text-body-sm text-muted-foreground">
                  USD, before tax and refunds ·{' '}
                  <Link
                    to={`/reports/sales?${query}`}
                    className="font-medium text-primary hover:underline"
                  >
                    Sales report
                  </Link>
                </span>
              </CardHeader>
              <CardContent>
                {none ? (
                  <Quiet {...none} closed={d.day?.state === 'closed' && d.sales.everSold} />
                ) : (
                  <SalesByHour dashboard={d} />
                )}
              </CardContent>
            </Card>
            <TopItems dashboard={d} items={d.sales.topItems} />
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">{side}</div>
        </div>
      ) : (
        <>
          <p className="text-body text-muted-foreground">
            Sales figures are for people who may see reports. Ask an owner if you need them.
          </p>
          <div className="grid items-start gap-2.5 lg:grid-cols-2">{side}</div>
        </>
      )}
    </div>
  );
}

/** The day and place in words, the range switch and Export. */
function Heading({
  dashboard: d,
  exportHref,
  quiet,
}: {
  dashboard: Dashboard;
  exportHref: string | null;
  quiet: boolean;
}) {
  const navigate = useNavigate();
  const where = d.locations.length === 1 ? d.locations[0]!.name : `${d.locations.length} locations`;
  const line = [
    d.mixedDays
      ? 'Each location on its own trading day'
      : isOneDay(d)
        ? longDay(d.from)
        : daysLabel(d.from, d.to),
    where,
    d.day?.state === 'closed' ? 'closed today' : null,
    d.day?.firstOrderAt ? `trading since ${d.day.firstOrderAt}` : null,
  ];
  const go = (range: DashboardRange) =>
    void navigate(
      range === 'today'
        ? '/'
        : range === 'custom'
          ? `/?range=custom&from=${d.from}&to=${d.to}`
          : `/?range=${range}`,
    );
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-body-lg text-muted-foreground">{line.filter(Boolean).join(' · ')}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {d.sales ? (
            <SegmentedControl
              label="Days"
              value={d.range}
              options={DASHBOARD_RANGE_LABELS}
              onChange={go}
            />
          ) : null}
          {exportHref ? (
            <Button asChild variant="outline">
              <a href={exportHref} download>
                <Download aria-hidden /> Export
              </a>
            </Button>
          ) : null}
        </div>
      </div>
      {d.range === 'custom' ? (
        <Form
          key={`${d.from}|${d.to}`}
          method="get"
          className="flex flex-wrap items-center justify-end gap-1"
        >
          <input type="hidden" name="range" value="custom" />
          {(['from', 'to'] as const).map((name) => (
            <label key={name} className="flex items-center gap-1 text-body text-muted-foreground">
              {name === 'from' ? 'From' : 'To'}
              <input
                type="date"
                name={name}
                required
                defaultValue={d[name]}
                className={cn(selectClass, 'w-auto')}
              />
            </label>
          ))}
          <Button type="submit" variant="outline">
            Show
          </Button>
        </Form>
      ) : null}
      {d.sales && !quiet ? (
        <p className="text-body-sm text-muted-foreground">{comparisonNote(d, d.sales.previous)}</p>
      ) : null}
    </div>
  );
}

const tileClass = 'min-w-0 max-sm:p-1.5 max-sm:[&>div:nth-child(2)]:text-title';

function Tiles({ dashboard: d, quiet }: { dashboard: Dashboard; quiet: boolean }) {
  const s = d.sales;
  const against = s ? comparedWith(d, s.previous) : '';
  const compare = (now: number, before: number) => {
    if (!s || quiet) return null;
    const c = s.previous.orders > 0 ? change(now, before) : null;
    if (c === null) return `No sales ${against}`;
    const Icon = c < 0 ? TrendingDown : TrendingUp;
    return (
      <>
        <span
          className={cn(
            'mr-0.5 inline-flex items-center gap-0.5 font-medium',
            c > 0 ? 'text-success' : c < 0 ? 'text-danger' : 'text-foreground',
          )}
        >
          <Icon className="size-1.75" aria-hidden />
          {changeLabel(c)}
        </span>{' '}
        vs {against}
      </>
    );
  };
  const trend = (of: (t: NonNullable<Dashboard['sales']>['trend'][number]) => number) =>
    s ? <TrendLine values={s.trend.map(of)} label="The last 14 full days" /> : null;
  const today = d.range === 'today';
  return (
    <div className="grid grid-cols-2 gap-1.5 sm:gap-2 xl:grid-cols-4">
      {s ? (
        <>
          <StatTile
            className={tileClass}
            data-testid="net-sales"
            label={today ? 'Net sales today' : 'Net sales'}
            value={salesMoney(s.current.netMinor)}
            detail={compare(s.current.netMinor, s.previous.netMinor)}
          >
            {trend((t) => t.netMinor)}
          </StatTile>
          <StatTile
            className={tileClass}
            data-testid="covers"
            label="Covers"
            value={s.current.covers.toLocaleString('en-US')}
            detail={compare(s.current.covers, s.previous.covers)}
          >
            {trend((t) => t.covers)}
          </StatTile>
          <StatTile
            className={tileClass}
            data-testid="average-bill"
            label="Average bill"
            value={s.current.orders ? formatMoney(s.current.averageOrderMinor) : '–'}
            detail={compare(s.current.averageOrderMinor, s.previous.averageOrderMinor)}
          >
            {trend((t) => t.averageOrderMinor)}
          </StatTile>
        </>
      ) : null}
      {d.tables ? (
        <StatTile
          className={tileClass}
          data-testid="open-tables"
          label="Open tables"
          value={d.tables.total ? `${d.tables.open} of ${d.tables.total}` : '–'}
          detail={
            d.tables.total
              ? `${Math.round((d.tables.open * 100) / d.tables.total)}% seated ${
                  d.offline.length ? 'at the last sync' : 'right now'
                }`
              : 'No tables laid out'
          }
        >
          {d.tables.total ? (
            <div className="mt-auto pt-1" aria-hidden>
              <div className="h-1 rounded-full bg-muted">
                <div
                  className="h-1 rounded-full bg-primary"
                  style={{ width: `${(d.tables.open * 100) / d.tables.total}%` }}
                />
              </div>
            </div>
          ) : null}
        </StatTile>
      ) : null}
    </div>
  );
}

/** Nothing sold, and why. */
function Quiet({ title, text, closed }: { title: string; text: string; closed: boolean }) {
  const Icon = closed ? Moon : Receipt;
  return (
    <div className="grid justify-items-center gap-0.5 py-6 text-center">
      <Icon className="mb-0.5 size-3 text-muted-foreground" aria-hidden />
      <p className="text-body-lg font-semibold">{title}</p>
      <p className="text-body text-muted-foreground">{text}</p>
    </div>
  );
}

type TopItem = NonNullable<Dashboard['sales']>['topItems'][number];

function TopItems({ dashboard: d, items }: { dashboard: Dashboard; items: TopItem[] }) {
  const best = items[0]?.netMinor ?? 1;
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex items-center justify-between gap-1 p-2.5 pb-1.5">
        <CardTitle>{d.range === 'today' ? 'Top items today' : 'Top items'}</CardTitle>
        <span className="text-body-sm text-muted-foreground">by net sales</span>
      </div>
      {items.length === 0 ? (
        <p className="border-t p-2.5 text-body text-muted-foreground">
          {d.range === 'today' ? 'Nothing sold today.' : 'Nothing sold on these days.'}
        </p>
      ) : (
        <div className="border-t [&>div]:rounded-none [&>div]:border-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead className="max-sm:hidden">Category</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Net sales</TableHead>
                <TableHead className="w-17 max-sm:hidden">Share</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((i) => (
                <TableRow key={`${i.name}|${i.categoryName}`}>
                  <TableCell className="font-medium">{i.name}</TableCell>
                  <TableCell className="text-muted-foreground max-sm:hidden">
                    {i.categoryName}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {i.units.toLocaleString('en-US')}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(i.netMinor)}
                  </TableCell>
                  <TableCell className="max-sm:hidden">
                    <div
                      className="h-0.75 rounded-full bg-primary"
                      style={{ width: `${(i.netMinor * 100) / best}%` }}
                      title="Against the best seller"
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  );
}

function Tile({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={cn('grid size-4.5 shrink-0 place-items-center rounded-md', tone)}>
      {children}
    </span>
  );
}

/** Every location's Relay (design: "Relay status"), whichever location is selected. */
function RelayStatus({
  dashboard: d,
  relays,
  now,
}: {
  dashboard: Dashboard;
  relays: readonly RelayLocationStatus[];
  now: number;
}) {
  const viewer = useViewer();
  const clockOf = useClockOf();
  const manage = canOpenPage(hqPage('devices'), viewer);
  if (relays.length === 0 && !manage) return null;
  const covered = new Set(d.offline.map((o) => o.locationId));
  const elsewhere = relays.filter((r) => r.state === 'offline' && !covered.has(r.locationId));
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Relay status</CardTitle>
        {manage ? (
          <Link to="/devices" className="text-body font-medium hover:underline">
            Devices
          </Link>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-2">
        {relays.length === 0 ? (
          <p className="text-body text-muted-foreground">
            No Relay yet. With one on the venue&rsquo;s PC, the tablets keep working when the
            internet does not.{' '}
            <Link to="/devices/relay" className="font-medium text-primary hover:underline">
              Pair a Relay
            </Link>
          </p>
        ) : null}
        {relays.map((r) => {
          const state = RELAY_STATE[r.state];
          const seen = r.lastSyncAt ?? r.lastSeenAt;
          return (
            <div key={r.relayId} className="flex items-center gap-1.5" data-testid="relay-row">
              <Tile tone="bg-muted">
                <Server className="size-2.25" aria-hidden />
              </Tile>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{r.locationName}</p>
                <p className="truncate text-body-sm text-muted-foreground">
                  {r.state === 'attention'
                    ? `${count(r.held, 'change')} to review`
                    : r.state === 'offline'
                      ? `Trading locally${r.queuePending ? ` · ${r.queuePending} queued` : ''}`
                      : r.state === 'pending'
                        ? `${count(r.tablets, 'tablet')} · uploading ${r.queuePending}`
                        : [
                            count(r.tablets, 'tablet'),
                            r.kitchenScreens ? count(r.kitchenScreens, 'kitchen screen') : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                </p>
              </div>
              <div className="grid justify-items-end gap-0.25">
                <StatusPill tone={state.tone}>{state.label}</StatusPill>
                <span className="text-caption text-muted-foreground">
                  {seen ? `synced ${ago(seen, now, clockOf(r.locationId))}` : 'never synced'}
                </span>
              </div>
            </div>
          );
        })}
        {elsewhere.length ? (
          <p className="flex items-start gap-1 rounded-md bg-warning-soft p-1.5 text-body-sm">
            <TriangleAlert className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
            {elsewhere.map((r) => r.locationName).join(', ')}: out of reach. Orders and payments
            continue on the Relay and sync when it reconnects.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function LowStock({
  dashboard: d,
  stock,
}: {
  dashboard: Dashboard;
  stock: NonNullable<Dashboard['lowStock']>;
}) {
  const several = d.locations.length > 1;
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Low stock</CardTitle>
        <Link
          to="/reports/inventory?tab=value"
          className="text-body-sm text-muted-foreground hover:underline"
        >
          {stock.count} below par
        </Link>
      </CardHeader>
      <CardContent className="grid gap-2">
        {stock.items.length === 0 ? (
          <p className="text-body text-muted-foreground">Nothing is below its par level.</p>
        ) : null}
        {stock.items.map((i) => {
          const urgent = i.qtyMilli * 3 <= i.parMilli;
          return (
            <div
              key={`${i.locationId}|${i.stockItemId}`}
              className="flex items-center gap-1.5"
              data-testid="low-stock-row"
            >
              <Tile tone={urgent ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning'}>
                <Package className="size-2.25" aria-hidden />
              </Tile>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{i.name}</p>
                <p className="text-body-sm text-muted-foreground">
                  {formatQuantity(i.qtyMilli, i.baseUnit)} left · par{' '}
                  {formatQuantity(i.parMilli, i.baseUnit)}
                  {several ? ` · ${i.locationName}` : ''}
                </p>
              </div>
              <Button asChild variant="outline">
                {i.canOrder ? (
                  <Link
                    to={`/purchasing/new?item=${i.stockItemId}&location=${i.locationId}`}
                    aria-label={`Reorder ${i.name}`}
                  >
                    Reorder
                  </Link>
                ) : (
                  <Link to={`/inventory/${i.stockItemId}`} aria-label={`Open ${i.name}`}>
                    Open
                  </Link>
                )}
              </Button>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

/** What is left before the first sale; gone once there has been one. */
function GettingStarted({ steps }: { steps: NonNullable<Dashboard['setup']> }) {
  const viewer = useViewer();
  const { done, total } = setupProgress(steps);
  const next = steps.find((s) => !s.done && !s.optional)?.key;
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Getting started</CardTitle>
        <span className="text-body-sm text-muted-foreground">
          {done} of {total} done
        </span>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-1.5">
          {steps.map((s) => {
            const t = SETUP_TEXT[s.key];
            const page = t.page ? hqPage(t.page) : null;
            return (
              <li key={s.key} className="flex items-center gap-1.5" data-step={s.key}>
                {s.done ? (
                  <Check className="size-2.5 shrink-0 text-success" aria-label="Done" />
                ) : (
                  <Circle className="size-2.5 shrink-0 text-muted-foreground" aria-label="To do" />
                )}
                <div className="min-w-0 flex-1">
                  <p className={cn('font-medium', s.done && 'text-muted-foreground')}>
                    {t.title}
                    {s.optional ? (
                      <span className="font-normal text-muted-foreground"> · optional</span>
                    ) : null}
                  </p>
                  {s.done ? null : <p className="text-body-sm text-muted-foreground">{t.text}</p>}
                </div>
                {!s.done && page && canOpenPage(page, viewer) ? (
                  <Button asChild variant={s.key === next ? 'primary' : 'outline'}>
                    <Link to={page.path} aria-label={t.title}>
                      Open
                    </Link>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
