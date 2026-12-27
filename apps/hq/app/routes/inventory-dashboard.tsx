import { formatQuantity, type InventoryDashboard } from '@tably/domain';
import {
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
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { InventoryTabs, PageHeader } from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { poNumber, shortDate } from '../lib/purchasing';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-dashboard';

export const meta: Route.MetaFunction = () => [{ title: 'Inventory dashboard · Tably HQ' }];
export const handle: PageHandle = { section: 'Inventory', title: 'Inventory dashboard' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { locationId, locationName, locationKind } = await loadInventoryContext(request, context);
  return {
    locationId,
    locationName,
    dashboard:
      locationKind === 'venue'
        ? await apiOrThrow<InventoryDashboard>(
            context,
            `/locations/${locationId}/inventory-dashboard`,
          )
        : null,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A card with the way to the page its figures are from. */
function Part({
  title,
  to,
  all,
  children,
}: {
  title: string;
  to: string;
  all: string;
  children: ReactNode;
}) {
  return (
    <Card className="overflow-hidden p-0">
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>{title}</CardTitle>
        <Link to={to} className="text-body-sm text-primary hover:underline">
          {all}
        </Link>
      </CardHeader>
      {children}
    </Card>
  );
}

const Nothing = ({ children }: { children: string }) => (
  <CardContent className="text-body text-muted-foreground">{children}</CardContent>
);

/** Each share of the stock value as a bar. */
function Shares({
  rows,
  whole,
}: {
  rows: { key: string; name: string; valueMinor: number }[];
  whole: number;
}) {
  return (
    <CardContent className="grid gap-1.5">
      {rows.map((r) => {
        const share = whole > 0 ? (r.valueMinor * 100) / whole : 0;
        return (
          <div key={r.key} className="grid gap-0.5">
            <div className="flex justify-between gap-1 text-body">
              <span className="truncate">{r.name}</span>
              <span className="tabular-nums">
                {formatMoney(r.valueMinor)}{' '}
                <span className="text-muted-foreground">{share.toFixed(1)}%</span>
              </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div
                className="h-1 rounded-full bg-primary"
                style={{ width: `${Math.min(100, Math.max(0, share))}%` }}
              />
            </div>
          </div>
        );
      })}
    </CardContent>
  );
}

export default function Dashboard({ loaderData }: Route.ComponentProps) {
  const { locationId, locationName, dashboard: d } = loaderData;
  const clock = useClockOf()(locationId);
  if (!d)
    return (
      <div className="grid gap-3">
        <PageHeader description={`${locationName} keeps no stock. Choose a venue.`} />
        <InventoryTabs />
      </div>
    );
  const { stock, low, suppliers, orders, attention, reconciliation } = d;
  const notes = [
    { text: 'Menu items sold without a recipe', n: attention.noRecipe },
    { text: 'Sales that could not take their stock', n: attention.failed },
    { text: 'Items below zero', n: attention.below },
  ];
  return (
    <div className="grid gap-3">
      <PageHeader description={`Stock, suppliers and orders of ${locationName} now.`} />
      <InventoryTabs />
      {d.counted ? null : (
        <p className="rounded-lg border bg-info-soft p-2 text-body">
          Nothing has been counted here yet, so what is low is not known.{' '}
          <Link to="/inventory/counts" className="text-primary hover:underline">
            Start with the opening stock count
          </Link>
        </p>
      )}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Stock value"
          value={formatMoney(stock.valueMinor)}
          detail={`${plural(stock.items, 'item')} in stock`}
        />
        <StatTile label="Low stock" value={low.count} detail="Below their par level" />
        <StatTile
          label="We owe suppliers"
          value={formatMoney(suppliers.owedMinor)}
          detail={[
            plural(suppliers.unpaid, 'unpaid bill'),
            ...(suppliers.overdue ? [`${suppliers.overdue} overdue`] : []),
          ].join(' · ')}
        />
        <StatTile
          label="Open orders"
          value={orders.open}
          detail={[
            `${formatMoney(orders.totalMinor)} on order`,
            ...(orders.arriving ? [`${orders.arriving} arriving this week`] : []),
            ...(orders.overdue ? [`${orders.overdue} overdue`] : []),
          ].join(' · ')}
        />
      </div>
      <div className="grid items-start gap-2 lg:grid-cols-2">
        <Part title="Low stock" to="/inventory" all="All stock items">
          {low.items.length === 0 ? (
            <Nothing>Nothing is below its par level.</Nothing>
          ) : (
            <CardContent>
              <Table aria-label="Low stock">
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead className="text-right">On hand</TableHead>
                    <TableHead className="text-right">Par</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {low.items.map((i) => (
                    <TableRow key={i.stockItemId}>
                      <TableCell>
                        <Link to={`/inventory/${i.stockItemId}`} className="hover:underline">
                          {i.name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-warning">
                        {formatQuantity(i.qtyMilli, i.baseUnit)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatQuantity(i.parMilli, i.baseUnit)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          )}
          {low.count > low.items.length ? (
            <Nothing>{`And ${low.count - low.items.length} more.`}</Nothing>
          ) : null}
        </Part>
        <Part title="Orders on their way" to="/purchasing" all="All purchase orders">
          {orders.next.length === 0 ? (
            <Nothing>No order is waiting for a delivery.</Nothing>
          ) : (
            <CardContent>
              <Table aria-label="Orders on their way">
                <TableHeader>
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead>Expected</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.next.map((o) => (
                    <TableRow key={o.id}>
                      <TableCell>
                        <Link to={`/purchasing/${o.id}`} className="font-medium hover:underline">
                          {poNumber(o.number)}
                        </Link>
                        <div className="text-body-sm text-muted-foreground">{o.supplierName}</div>
                      </TableCell>
                      <TableCell>
                        <span className="flex items-center gap-1">
                          {shortDate(o.expectedDate)}
                          {o.overdue ? <StatusPill tone="warning">Overdue</StatusPill> : null}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMoney(o.totalMinor)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          )}
        </Part>
        <Part title="Value by category" to="/reports/inventory" all="Stock value">
          {d.categories.length === 0 ? (
            <Nothing>No stock yet.</Nothing>
          ) : (
            <Shares
              whole={stock.valueMinor}
              rows={d.categories.map((c) => ({ key: c.id ?? 'none', ...c }))}
            />
          )}
        </Part>
        {d.places.length > 1 ? (
          <Part title="Value by place" to="/inventory/places" all="Places">
            <Shares whole={stock.valueMinor} rows={d.places.map((p) => ({ key: p.id, ...p }))} />
          </Part>
        ) : null}
        <Part title="Suppliers we owe" to="/purchasing/bills" all="All bills">
          {suppliers.most.length === 0 ? (
            <Nothing>Every bill is paid.</Nothing>
          ) : (
            <CardContent>
              <Table aria-label="Suppliers we owe">
                <TableHeader>
                  <TableRow>
                    <TableHead>Supplier</TableHead>
                    <TableHead className="text-right">Unpaid bills</TableHead>
                    <TableHead className="text-right">Owed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {suppliers.most.map((s) => (
                    <TableRow key={s.supplierId}>
                      <TableCell>
                        {s.name}
                        {s.overdue ? (
                          <div className="text-body-sm text-danger">{s.overdue} overdue</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{s.unpaid}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMoney(s.owedMinor)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          )}
        </Part>
        <Part title="Needs attention" to="/inventory/attention" all="Last 7 days">
          <CardContent className="grid gap-1.5 text-body">
            {notes.map((n) => (
              <div key={n.text} className="flex justify-between gap-1">
                <span>{n.text}</span>
                <strong className="tabular-nums">{n.n}</strong>
              </div>
            ))}
            <div className="flex items-center justify-between gap-1 border-t pt-1.5">
              <span className="text-body-sm text-muted-foreground">
                {reconciliation
                  ? `Stock compared with the books ${clock.dayTime(reconciliation.checkedAt)}`
                  : 'Stock has not been compared with the books yet'}
              </span>
              {reconciliation ? (
                <StatusPill tone={reconciliation.ok ? 'success' : 'danger'}>
                  {reconciliation.ok ? 'Matches' : 'Does not match'}
                </StatusPill>
              ) : null}
            </div>
          </CardContent>
        </Part>
      </div>
    </div>
  );
}
