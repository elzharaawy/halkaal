import { SALES_CHANNEL_LABEL, tillNetOf, type SalesReport } from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { AlertTriangle, Check } from 'lucide-react';
import { Link } from 'react-router';
import { HourBars } from '../components/hour-bars';
import { SalesReportBar, useQueryLink } from '../components/sales-report-bar';
import { countOf } from '../lib/invoices';
import { formatMoney } from '../lib/money';
import { day, pct } from '../lib/reports';
import { categoryRows, change, changeLabel, daysLabel, salesMoney } from '../lib/sales-report';
import { loadSalesReport } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-sales';

export const meta: Route.MetaFunction = () => [{ title: 'Sales summary · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Sales summary' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSalesReport(request, context);
}

function Change({ now, before, suffix }: { now: number; before?: number; suffix?: string }) {
  const c = change(now, before);
  if (c === null) return suffix ? <>{suffix}</> : null;
  return (
    <>
      <span className={cn('font-medium', c > 0 ? 'text-success' : c < 0 ? 'text-danger' : '')}>
        {changeLabel(c)}
      </span>
      {suffix ? (suffix.startsWith('vs ') ? ` ${suffix}` : ` · ${suffix}`) : ''}
    </>
  );
}

export default function SalesSummaryPage({ loaderData }: Route.ComponentProps) {
  const { report, range, compare, locationId, choices } = loaderData;
  const link = useQueryLink();
  const s = report.current;
  const p = report.previous?.summary;

  return (
    <div className="grid gap-3">
      <SalesReportBar
        tab="Summary"
        range={range}
        from={report.from}
        to={report.to}
        locationId={locationId}
        choices={choices}
        shown={report.locations}
        exportPath="/reports/sales/export"
        report="sales-summary"
        actions={
          <Button asChild variant="outline">
            <Link to={link({ compare: compare === 'previous' ? 'none' : null })}>
              {compare === 'previous' ? 'Compare: previous period' : 'Compare: off'}
            </Link>
          </Button>
        }
      />

      <div
        className={cn(
          'grid gap-2 md:grid-cols-3',
          s.invoices ? 'xl:grid-cols-6' : 'xl:grid-cols-5',
        )}
      >
        <StatTile
          label="Net sales"
          value={salesMoney(s.netMinor)}
          detail={
            <Change
              now={s.netMinor}
              before={p?.netMinor}
              suffix={
                report.previous
                  ? `vs ${daysLabel(report.previous.from, report.previous.to)}`
                  : 'before tax, after refunds'
              }
            />
          }
        />
        <StatTile
          label="Orders"
          value={s.totals.orders.toLocaleString('en-US')}
          detail={
            <Change
              now={s.totals.orders}
              before={p?.totals.orders}
              suffix={`${s.totals.covers.toLocaleString('en-US')} covers`}
            />
          }
        />
        <StatTile
          label="Average order"
          value={s.totals.orders ? formatMoney(s.averageOrderMinor) : '–'}
          detail={
            <Change now={s.averageOrderMinor} before={p?.averageOrderMinor} suffix="before tax" />
          }
        />
        <StatTile
          label="Tips"
          value={salesMoney(s.tipsMinor)}
          detail={`${pct(s.tipsMinor, s.netMinor)} of net · held to pay out`}
        />
        <StatTile
          label="Refunds"
          value={formatMoney(s.totals.refunds.amountMinor)}
          detail={`${s.totals.refunds.count} ${s.totals.refunds.count === 1 ? 'refund' : 'refunds'} · ${pct(s.totals.refunds.netMinor, s.totals.netSalesMinor)} of net`}
        />
        {s.invoices ? (
          <StatTile
            label="Invoices"
            value={salesMoney(s.netMinor - tillNetOf(s))}
            detail={[
              countOf(s.invoices.issued, 'invoice'),
              ...(s.invoices.creditNotes ? [countOf(s.invoices.creditNotes, 'credit note')] : []),
            ].join(', ')}
          />
        ) : null}
      </div>

      <div className="grid gap-2 xl:grid-cols-[minmax(0,1fr)_372px]">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Net sales per day</CardTitle>
            {report.previous ? (
              <span className="flex items-center gap-2 text-body-sm text-muted-foreground">
                <span className="flex items-center gap-0.5">
                  <i className="inline-block h-0.5 w-2 bg-primary" aria-hidden /> This period
                </span>
                <span className="flex items-center gap-0.5">
                  <i
                    className="inline-block w-2 border-t-2 border-dashed border-muted-foreground"
                    aria-hidden
                  />{' '}
                  Previous
                </span>
              </span>
            ) : null}
          </CardHeader>
          <CardContent>
            <DayChart report={report} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>By hour</CardTitle>
            <span className="text-body-sm text-muted-foreground">net, all days</span>
          </CardHeader>
          <CardContent>
            <HourBars
              label="Net sales by hour"
              values={report.current.byHour.map((h) => ({ hour: h.hour, value: h.netMinor }))}
              format={formatMoney}
            />
          </CardContent>
        </Card>
      </div>

      <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_372px]">
        <Card className="overflow-hidden p-0">
          <CategoryTable report={report} />
        </Card>
        <div className="grid gap-2">
          <Payments report={report} />
          <Channels report={report} />
        </div>
      </div>
    </div>
  );
}

function CategoryTable({ report }: { report: SalesReport }) {
  const s = report.current;
  const rows = categoryRows(report);
  const total = change(s.netMinor, report.previous?.summary.netMinor);
  const sum = (k: 'units' | 'netMinor' | 'taxMinor' | 'grossMinor') =>
    rows.reduce((t, r) => t + r[k], 0);
  const prevLabel = report.previous ? `vs ${day(report.previous.from)}…` : null;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Category</TableHead>
          <TableHead className="text-right">Orders</TableHead>
          <TableHead className="text-right">Units</TableHead>
          <TableHead className="text-right">Net</TableHead>
          <TableHead className="text-right">Tax</TableHead>
          <TableHead className="text-right">Gross</TableHead>
          {prevLabel ? <TableHead className="text-right">{prevLabel}</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
              No sales on these days.
            </TableCell>
          </TableRow>
        ) : null}
        {rows.map((c) => (
          <TableRow key={c.categoryId ?? 'other'}>
            <TableCell className="font-medium">{c.name}</TableCell>
            <TableCell className="text-right tabular-nums">
              {c.orders.toLocaleString('en-US')}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {c.units.toLocaleString('en-US')}
            </TableCell>
            <TableCell className="text-right tabular-nums">{salesMoney(c.netMinor)}</TableCell>
            <TableCell className="text-right tabular-nums">{salesMoney(c.taxMinor)}</TableCell>
            <TableCell className="text-right tabular-nums">{salesMoney(c.grossMinor)}</TableCell>
            {prevLabel ? (
              <TableCell className="text-right tabular-nums">
                <ChangeCell value={c.change} />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
        {rows.length ? (
          <TableRow className="font-semibold">
            <TableCell>Total</TableCell>
            <TableCell className="text-right tabular-nums">
              {s.totals.orders.toLocaleString('en-US')}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {sum('units').toLocaleString('en-US')}
            </TableCell>
            <TableCell className="text-right tabular-nums">{salesMoney(sum('netMinor'))}</TableCell>
            <TableCell className="text-right tabular-nums">{salesMoney(sum('taxMinor'))}</TableCell>
            <TableCell className="text-right tabular-nums">
              {salesMoney(sum('grossMinor'))}
            </TableCell>
            {prevLabel ? (
              <TableCell className="text-right tabular-nums">
                <ChangeCell value={total} />
              </TableCell>
            ) : null}
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
  );
}

function ChangeCell({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">–</span>;
  return (
    <span className={value > 0 ? 'text-success' : value < 0 ? 'text-danger' : ''}>
      {changeLabel(value)}
    </span>
  );
}

/** In venue vs online orders (storefront, paid at the till): net after refunds, with each one's share. */
function Channels({ report }: { report: SalesReport }) {
  const rows = report.current.byChannel;
  const total = rows.reduce((t, c) => t + Math.max(c.netMinor, 0), 0);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>By channel</CardTitle>
        <span className="text-body-sm text-muted-foreground">net</span>
      </CardHeader>
      <CardContent className="grid gap-2">
        {rows.map((c) => {
          const share = total > 0 ? (Math.max(c.netMinor, 0) * 100) / total : 0;
          return (
            <div key={c.channel} className="grid gap-0.5" data-testid={`channel-${c.channel}`}>
              <div className="flex justify-between text-body">
                <span>
                  {SALES_CHANNEL_LABEL[c.channel]}{' '}
                  <span className="text-muted-foreground">
                    {c.channel === 'invoice'
                      ? '· outside the till'
                      : `· ${c.orders.toLocaleString('en-US')} ${c.orders === 1 ? 'order' : 'orders'}`}
                  </span>
                </span>
                <span className="tabular-nums">{salesMoney(c.netMinor)}</span>
              </div>
              <div className="h-1 rounded-full bg-muted" aria-hidden>
                <div className="h-1 rounded-full bg-primary" style={{ width: `${share}%` }} />
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function Payments({ report }: { report: SalesReport }) {
  const s = report.current;
  const taken = s.totals.payments.reduce((t, p) => t + p.amountMinor + p.tipMinor, 0);
  const tipOf = (m: string) => s.totals.payments.find((p) => p.method === m)?.tipMinor ?? 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Payments</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        {s.totals.payments.map((p) => {
          const v = p.amountMinor + p.tipMinor;
          const share = taken > 0 ? (v * 100) / taken : 0;
          return (
            <div key={p.method} className="grid gap-0.5">
              <div className="flex justify-between text-body">
                <span className="capitalize">
                  {p.method} <span className="text-muted-foreground">· {Math.round(share)}%</span>
                </span>
                <span className="tabular-nums">{formatMoney(v)}</span>
              </div>
              <div className="h-1 rounded-full bg-muted" aria-hidden>
                <div className="h-1 rounded-full bg-primary" style={{ width: `${share}%` }} />
              </div>
            </div>
          );
        })}
        <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 border-t pt-2 text-body">
          {s.totals.discountsMinor ? (
            <Row label="Discounts, already off net sales">
              {formatMoney(s.totals.discountsMinor - (s.totals.refunds.discountMinor ?? 0))}
            </Row>
          ) : null}
          {s.totals.taxes.map((t) => (
            <Row
              key={t.ratePpm}
              label={`Tax at ${(t.ratePpm / 10_000).toFixed(3).replace(/\.?0+$/, '')}%`}
            >
              {formatMoney(t.taxMinor)}
            </Row>
          ))}
          {s.totals.refunds.taxMinor ? (
            <Row label="Tax given back">{salesMoney(-s.totals.refunds.taxMinor)}</Row>
          ) : null}
          <Row
            label={`Tips (card ${formatMoney(tipOf('card'))} · cash ${formatMoney(tipOf('cash'))})`}
          >
            {salesMoney(s.tipsMinor)}
          </Row>
          <Row label="Refunds given back">{salesMoney(-s.totals.refunds.amountMinor)}</Row>
        </dl>
        {report.matchesLedger ? (
          <p className="flex items-center gap-0.5 text-body-sm text-success">
            <Check className="size-2" aria-hidden /> Matches the books for these days
          </p>
        ) : (
          <p role="alert" className="flex items-start gap-0.5 text-body-sm text-danger">
            <AlertTriangle className="mt-0.5 size-2 shrink-0" aria-hidden />
            Differs from the books: net {formatMoney(report.ledger.netMinor)}, tax{' '}
            {formatMoney(report.ledger.taxMinor)}, tips {formatMoney(report.ledger.tipsMinor)}. Tell
            support.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">{children}</dd>
    </>
  );
}

const W = 660;
const H = 150;

function DayChart({ report }: { report: SalesReport }) {
  const a = report.current.byDay.map((d) => d.netMinor);
  const b = report.previous?.summary.byDay.map((d) => d.netMinor) ?? [];
  const max = Math.max(1, ...a, ...b);
  const min = Math.min(0, ...a, ...b);
  const n = Math.max(a.length, b.length);
  const x = (i: number) => (n <= 1 ? W / 2 : 8 + (i * (W - 16)) / (n - 1));
  const y = (v: number) => 8 + ((max - v) * (H - 28)) / (max - min);
  const path = (vs: number[]) => vs.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join(' ');
  const days = report.current.byDay;
  const ticks = [
    ...new Set([0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1]),
  ].filter((i) => i >= 0 && days[i]);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-auto w-full"
      role="img"
      aria-label={`Net sales per day, ${days.length} days`}
    >
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} className="stroke-border" strokeWidth={1} />
      {b.length > 1 ? (
        <path
          d={path(b)}
          fill="none"
          className="stroke-muted-foreground"
          strokeWidth={1.5}
          strokeDasharray="4 4"
        />
      ) : null}
      {a.length > 1 ? (
        <path d={path(a)} fill="none" className="stroke-primary" strokeWidth={2.5} />
      ) : null}
      {a.length === 1 ? <circle cx={x(0)} cy={y(a[0]!)} r={4} className="fill-primary" /> : null}
      {ticks.map((i) => (
        <text
          key={i}
          x={x(i)}
          y={H - 4}
          textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'}
          className="fill-muted-foreground text-caption"
        >
          {day(days[i]!.day)}
        </text>
      ))}
    </svg>
  );
}
