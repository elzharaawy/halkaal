import {
  INVENTORY_ACCOUNT,
  INVENTORY_METHOD_LABEL,
  REPORT_RANGES,
  STOCK_CATEGORIES,
  valueByOwnCategory,
  WASTE_REASON_LABEL,
  type InventoryReport,
  type ReportKey,
  type StockReconciliation,
} from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabNav,
  tabNavItemActiveClass,
  tabNavItemClass,
} from '@tably/ui';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { fail, PageHeader, type ActionResult } from '../components/bits';
import { ExportMenu } from '../components/export-menu';
import { StockNotice } from '../components/stock-notice';
import { ValueShare } from '../components/value-share';
import { api, apiOrThrow } from '../lib/api.server';
import { clockOf } from '../lib/clock';
import { formatMoney } from '../lib/money';
import { CATEGORY_LABEL } from '../lib/quantity';
import {
  actualOf,
  actualValueOf,
  avgCost,
  belowPar,
  day,
  money,
  pct,
  qty,
  RANGE_LABEL,
  REPORT_TABS,
  signedMoney,
  signedQty,
  theoreticalRows,
  wastedItems,
  type ReportTab,
} from '../lib/reports';
import { loadReport } from '../lib/reports.server';
import type { ReportRange } from '@tably/domain';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-inventory';

export const meta: Route.MetaFunction = () => [{ title: 'Inventory reports · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Inventory', title: 'Inventory reports' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { report, location, tab } = await loadReport(request, context);
  const { reconciliation } = await apiOrThrow<{ reconciliation: StockReconciliation | null }>(
    context,
    `/locations/${location.id}/stock-reconciliation`,
  );
  return {
    report,
    tab,
    reconciliation,
    locationId: location.id,
    locationName: location.name,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (form.get('intent') !== 'reconcile') return fail('Unknown action');
  const result = await api(
    context,
    `/locations/${String(form.get('locationId'))}/stock-reconciliations`,
    {
      method: 'POST',
      body: {},
    },
  );
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

/** The tabs that can be e-mailed on a schedule. */
const SCHEDULED_AS: Partial<Record<ReportTab, ReportKey>> = {
  value: 'stock-value',
  theoretical: 'theoretical-actual',
  waste: 'waste',
};

// ─── page ────────────────────────────────────────────────────────────────────

export default function InventoryReports({ loaderData }: Route.ComponentProps) {
  const { report, tab, reconciliation, locationId, locationName } = loaderData;
  const [params] = useSearchParams();
  const link = (next: { tab?: ReportTab; range?: ReportRange }) => {
    const p = new URLSearchParams(params);
    if (next.tab) p.set('tab', next.tab);
    if (next.range) p.set('range', next.range);
    return `?${p.toString()}`;
  };
  const chip = (active: boolean) =>
    cn(
      'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
      active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
    );

  return (
    <div className="grid gap-3">
      <StockNotice reconciliation={reconciliation} locationId={locationId} quiet />
      <PageHeader
        actions={
          <ExportMenu
            path="/reports/inventory/export"
            query={`tab=${tab}&range=${report.range}`}
            report={SCHEDULED_AS[tab] ?? null}
            locationId={locationId}
          />
        }
      />
      <TabNav label="Report">
        {REPORT_TABS.map((t) => (
          <Link
            key={t.key}
            to={link({ tab: t.key })}
            aria-current={tab === t.key ? 'page' : undefined}
            className={cn(tabNavItemClass, tab === t.key && tabNavItemActiveClass)}
          >
            {t.label}
          </Link>
        ))}
      </TabNav>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Range">
          {REPORT_RANGES.map((r) => (
            <Link
              key={r}
              to={link({ range: r })}
              aria-current={report.range === r ? 'true' : undefined}
              className={chip(report.range === r)}
            >
              {RANGE_LABEL[r]}
            </Link>
          ))}
        </div>
        <p className="text-body text-muted-foreground">
          {day(report.fromDay)} to {day(report.toDay)} · {locationName}
          {report.range === 'count' && !report.lastCountAt ? ' · no count yet: last 30 days' : ''}
        </p>
      </div>
      {report.method !== 'recipe' && (tab === 'usage' || tab === 'theoretical') ? (
        <p className="rounded-lg bg-info-soft p-2 text-body">
          The inventory method is {INVENTORY_METHOD_LABEL[report.method]}: what sales used is shown
          here at the average cost, and is not booked with each sale. The profit and loss has{' '}
          {report.method === 'simple' ? 'what went to the kitchens.' : 'what full counts found.'}
        </p>
      ) : null}
      {tab === 'value' ? <StockValue report={report} /> : null}
      {tab === 'usage' ? <Usage report={report} /> : null}
      {tab === 'theoretical' ? <Theoretical report={report} /> : null}
      {tab === 'waste' ? <Waste report={report} /> : null}
      {tab === 'prices' ? <Prices report={report} /> : null}
      <StockNotice reconciliation={reconciliation} locationId={locationId} />
    </div>
  );
}

function Empty({ cols, children }: { cols: number; children: React.ReactNode }) {
  return (
    <TableRow>
      <TableCell colSpan={cols} className="py-4 text-center text-muted-foreground">
        {children}
      </TableCell>
    </TableRow>
  );
}

function Theoretical({ report }: { report: InventoryReport }) {
  const diff = report.theoreticalMinor - report.actualMinor;
  const rows = theoreticalRows(report.items);
  return (
    <>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Theoretical cost of sales"
          value={formatMoney(report.theoreticalMinor)}
          detail={`${pct(report.theoreticalMinor, report.salesNetMinor)} of sales · from recipes × sales`}
        />
        <StatTile
          label="Actual cost of sales"
          value={formatMoney(report.actualMinor)}
          detail={`${pct(report.actualMinor, report.salesNetMinor)} of sales · opening + purchases − closing`}
        />
        <StatTile
          label="Difference"
          value={money(diff)}
          detail={
            diff < 0
              ? `More used than sales explain${report.salesNetMinor > 0 ? ` · ${((-diff * 100) / report.salesNetMinor).toFixed(1)} points` : ''}`
              : diff > 0
                ? 'Less used than sales explain'
                : 'Sales explain everything used'
          }
        />
        <StatTile
          label="Sold without a recipe"
          value={`${report.soldWithoutRecipe} ${report.soldWithoutRecipe === 1 ? 'item' : 'items'}`}
          detail={
            <Link to="/inventory/attention" className="text-primary hover:underline">
              See Needs attention
            </Link>
          }
        />
      </div>
      <div className="grid gap-2 xl:grid-cols-[1fr_360px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Stock item</TableHead>
                <TableHead className="text-right">Should have used</TableHead>
                <TableHead className="text-right">Actually used</TableHead>
                <TableHead className="text-right">Difference</TableHead>
                <TableHead className="text-right">Value</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? <Empty cols={5}>Nothing was used in this range.</Empty> : null}
              {rows.map((i) => {
                const v = -(i.wasteValueMinor + i.countValueMinor);
                return (
                  <TableRow key={i.stockItemId}>
                    <TableCell className="font-medium">{i.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{qty(i.soldMilli, i)}</TableCell>
                    <TableCell className="text-right tabular-nums">{qty(actualOf(i), i)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {signedQty(actualOf(i) - i.soldMilli, i)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'text-right tabular-nums',
                        v < 0 ? 'text-danger' : v > 0 ? 'text-success' : '',
                      )}
                    >
                      {signedMoney(v)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
        <WasteByReason report={report} />
      </div>
    </>
  );
}

function WasteByReason({ report }: { report: InventoryReport }) {
  const total = report.waste.reduce((s, w) => s + w.valueMinor, 0);
  const top = Math.max(1, ...report.waste.map((w) => w.valueMinor));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Waste by reason</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        {report.waste.length === 0 ? (
          <p className="text-body text-muted-foreground">No waste logged in this range.</p>
        ) : null}
        {report.waste.map((w) => (
          <div key={w.reason} className="grid gap-0.5">
            <div className="flex justify-between text-body">
              <span>{WASTE_REASON_LABEL[w.reason]}</span>
              <span className="tabular-nums text-muted-foreground">
                {formatMoney(w.valueMinor)}
              </span>
            </div>
            <div className="h-1 rounded-full bg-muted" aria-hidden>
              <div
                className="h-1 rounded-full bg-primary"
                style={{ width: `${Math.max(2, (w.valueMinor * 100) / top)}%` }}
              />
            </div>
          </div>
        ))}
        <div className="flex justify-between border-t pt-2 text-body-lg font-semibold">
          <span>Total waste</span>
          <span className="tabular-nums">{formatMoney(total)}</span>
        </div>
      </CardContent>
    </Card>
  );
}

/** The value by the business's own category: the same rows as the exported and printed "By category". */
function ByOwnCategory({ report, total }: { report: InventoryReport; total: number }) {
  const groups = valueByOwnCategory(report.items);
  return (
    <Table aria-label="Value by category">
      <TableHeader>
        <TableRow>
          <TableHead>Category</TableHead>
          <TableHead className="text-right">Items</TableHead>
          <TableHead className="text-right">Value</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {groups.length === 0 ? <Empty cols={4}>No stock here yet.</Empty> : null}
        {groups.map((g) => (
          <TableRow key={g.id ?? 'none'}>
            <TableCell>
              <span className="flex items-center gap-1">
                <Link
                  to={`/inventory?category=${g.id ?? 'none'}`}
                  className="text-primary hover:underline"
                >
                  {g.name}
                </Link>
                {g.isActive ? null : <StatusPill>Archived</StatusPill>}
              </span>
            </TableCell>
            <TableCell className="text-right tabular-nums">{g.items}</TableCell>
            <TableCell className="text-right tabular-nums">{money(g.valueMinor)}</TableCell>
            <TableCell>
              <ValueShare part={g.valueMinor} whole={total} />
            </TableCell>
          </TableRow>
        ))}
        {groups.length > 0 ? (
          <TableRow className="font-semibold">
            <TableCell>Total</TableCell>
            <TableCell className="text-right tabular-nums">
              {groups.reduce((s, g) => s + g.items, 0)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{money(total)}</TableCell>
            <TableCell className="text-right tabular-nums">{total > 0 ? '100%' : '–'}</TableCell>
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
  );
}

function StockValue({ report }: { report: InventoryReport }) {
  const [by, setBy] = useState<'category' | 'item'>('category');
  const total = report.items.reduce((s, i) => s + i.valueMinor, 0);
  const low = report.items.filter(belowPar);
  return (
    <>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Stock value" value={formatMoney(total)} detail="At average cost, now" />
        {STOCK_CATEGORIES.map((c) => (
          <StatTile
            key={c}
            label={CATEGORY_LABEL[c]}
            value={formatMoney(
              report.items.filter((i) => i.category === c).reduce((s, i) => s + i.valueMinor, 0),
            )}
            detail={`Account ${INVENTORY_ACCOUNT[c]}`}
          />
        ))}
      </div>
      <div role="group" aria-label="Show" className="flex gap-1">
        {(['category', 'item'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={by === k}
            onClick={() => setBy(k)}
            className="h-4.5 rounded-full border bg-surface px-2 text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
          >
            {k === 'category' ? 'By category' : 'By item'}
          </button>
        ))}
      </div>
      <div className="grid items-start gap-2 xl:grid-cols-[1fr_360px]">
        <Card className="overflow-hidden p-0">
          {by === 'category' ? (
            <ByOwnCategory report={report} total={total} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Stock item</TableHead>
                  <TableHead className="text-right">On hand</TableHead>
                  <TableHead className="text-right">Average cost</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.items.length === 0 ? <Empty cols={4}>No stock here yet.</Empty> : null}
                {report.items.map((i) => (
                  <TableRow key={i.stockItemId}>
                    <TableCell>
                      <div className="font-medium">{i.name}</div>
                      <div className="text-body-sm text-muted-foreground">
                        {i.ownCategory ? `${i.ownCategory.name} · ` : ''}
                        {CATEGORY_LABEL[i.category]}
                        {i.area ? ` · ${i.area}` : ''}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <span className={cn(i.onHandMilli < 0 && 'text-danger')}>
                        {qty(i.onHandMilli, i)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{avgCost(i)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(i.valueMinor)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Low stock</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1.5">
            {low.length === 0 ? (
              <p className="text-body text-muted-foreground">Nothing is below its par level.</p>
            ) : null}
            {low.map((i) => (
              <div key={i.stockItemId} className="flex items-center justify-between gap-1">
                <Link to={`/inventory/${i.stockItemId}`} className="text-body hover:underline">
                  {i.name}
                </Link>
                <StatusPill tone={i.onHandMilli <= 0 ? 'danger' : 'warning'}>
                  {qty(i.onHandMilli, i)} of {qty(i.parMilli ?? 0, i)}
                </StatusPill>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function Usage({ report }: { report: InventoryReport }) {
  return (
    <Card className="overflow-hidden p-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Stock item</TableHead>
            <TableHead className="text-right">Opening</TableHead>
            <TableHead className="text-right">Received</TableHead>
            <TableHead className="text-right">Transfers</TableHead>
            <TableHead className="text-right">Used</TableHead>
            <TableHead className="text-right">Closing</TableHead>
            <TableHead className="text-right">Used value</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.items.length === 0 ? <Empty cols={7}>No stock here yet.</Empty> : null}
          {report.items.map((i) => (
            <TableRow key={i.stockItemId}>
              <TableCell className="font-medium">{i.name}</TableCell>
              <TableCell className="text-right tabular-nums">{qty(i.openingMilli, i)}</TableCell>
              <TableCell className="text-right tabular-nums">{qty(i.receivedMilli, i)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {signedQty(i.transferMilli, i)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{qty(actualOf(i), i)}</TableCell>
              <TableCell className="text-right tabular-nums">{qty(i.onHandMilli, i)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(actualValueOf(i))}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

function Waste({ report }: { report: InventoryReport }) {
  const rows = wastedItems(report.items);
  return (
    <div className="grid gap-2 xl:grid-cols-[1fr_360px]">
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Stock item</TableHead>
              <TableHead className="text-right">Wasted</TableHead>
              <TableHead className="text-right">Value</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? <Empty cols={3}>No waste logged in this range.</Empty> : null}
            {rows.map((i) => (
              <TableRow key={i.stockItemId}>
                <TableCell className="font-medium">{i.name}</TableCell>
                <TableCell className="text-right tabular-nums">{qty(i.wasteMilli, i)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {money(i.wasteValueMinor)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <WasteByReason report={report} />
    </div>
  );
}

function Prices({ report }: { report: InventoryReport }) {
  const clock = clockOf(report.timezone);
  return (
    <Card className="overflow-hidden p-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Received</TableHead>
            <TableHead>Stock item</TableHead>
            <TableHead>Supplier</TableHead>
            <TableHead className="text-right">Before</TableHead>
            <TableHead className="text-right">Now</TableHead>
            <TableHead className="text-right">Change</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.priceChanges.length === 0 ? (
            <Empty cols={6}>No delivery prices changed in this range.</Empty>
          ) : null}
          {report.priceChanges.map((p, n) => (
            <TableRow key={n}>
              <TableCell>{clock.day(p.receivedAt)}</TableCell>
              <TableCell>
                <div className="font-medium">{p.itemName}</div>
                <div className="text-body-sm text-muted-foreground">{p.unitName}</div>
              </TableCell>
              <TableCell>{p.supplierName}</TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(p.previousMinor)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(p.priceMinor)}</TableCell>
              <TableCell className="text-right">
                <StatusPill tone={p.changePpm > 0 ? 'warning' : 'success'}>
                  {`${p.changePpm > 0 ? '+' : '−'}${(Math.abs(p.changePpm) / 10_000).toFixed(1)}%`}
                </StatusPill>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
