import type { PurchaseOrderStatus, PurchaseOrderSummary, SupplierBill } from '@tably/domain';
import {
  Button,
  Input,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '@tably/ui';
import { Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader, PurchasingTabs, usePermissions } from '../components/bits';
import { clockOf } from '../lib/clock';
import { apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { PO_LABEL, PO_TONE, poNumber, shortDate } from '../lib/purchasing';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing';

export const meta: Route.MetaFunction = () => [{ title: 'Purchase orders · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'Purchase orders' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const { orders } = await apiOrThrow<{ orders: PurchaseOrderSummary[] }>(
    context,
    `/locations/${data.locationId}/purchase-orders`,
  );
  const { bills } = await apiOrThrow<{ bills: SupplierBill[] }>(
    context,
    `/locations/${data.locationId}/supplier-bills`,
  );
  return {
    locationName: data.locationName,
    orders,
    owedMinor: bills.reduce((s, b) => s + b.balanceMinor, 0),
    dueSoon: bills.filter((b) => b.balanceMinor > 0 && b.status !== 'paid').length,
    today: clockOf(data.timezone).isoDay(new Date()),
  };
}

const FILTERS: PurchaseOrderStatus[] = ['draft', 'sent', 'part_received', 'received', 'cancelled'];

export default function PurchaseOrders({ loaderData }: Route.ComponentProps) {
  const { locationName, orders, owedMinor, dueSoon, today } = loaderData;
  const canManage = usePermissions().includes('inventory:manage');
  const [params, setParams] = useSearchParams();
  const status = params.get('status') as PurchaseOrderStatus | null;
  const search = (params.get('q') ?? '').toLowerCase();
  const shown = orders.filter(
    (o) =>
      (!status || o.status === status) &&
      (!search ||
        o.supplierName.toLowerCase().includes(search) ||
        poNumber(o.number).toLowerCase().includes(search)),
  );
  const open = orders.filter((o) => o.status === 'sent' || o.status === 'part_received');
  const week = new Date(`${today}T00:00:00Z`);
  week.setUTCDate(week.getUTCDate() + 7);
  const weekEnd = week.toISOString().slice(0, 10);
  const arriving = open
    .filter((o) => o.expectedDate && o.expectedDate >= today && o.expectedDate <= weekEnd)
    .sort((a, b) => (a.expectedDate ?? '').localeCompare(b.expectedDate ?? ''));
  const overdue = new Set(
    open.filter((o) => o.expectedDate && o.expectedDate < today).map((o) => o.id),
  );
  const partial = orders.filter((o) => o.status === 'part_received');
  const count = (s: PurchaseOrderStatus) => orders.filter((o) => o.status === s).length;
  const setFilter = (s: string | null) => {
    const next = new URLSearchParams(params);
    if (s) next.set('status', s);
    else next.delete('status');
    setParams(next, { replace: true });
  };
  const chip = (active: boolean) =>
    cn(
      'rounded-full border px-1.5 py-0.5 text-body transition-colors',
      active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
    );

  return (
    <>
      <PageHeader
        description={`Orders to suppliers for ${locationName}.`}
        actions={
          canManage ? (
            <Button asChild>
              <Link to="/purchasing/new">
                <Plus aria-hidden /> New purchase order
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Open orders"
          value={open.length}
          detail={`${formatMoney(open.reduce((s, o) => s + o.totalMinor, 0))} on order`}
        />
        <StatTile
          label="Arriving this week"
          value={arriving.length}
          detail={[
            arriving[0]
              ? `Next: ${arriving[0].supplierName}, ${shortDate(arriving[0].expectedDate)}`
              : 'Nothing expected',
            ...(overdue.size ? [`${overdue.size} overdue`] : []),
          ].join(' · ')}
        />
        <StatTile
          label="Part received"
          value={partial.length}
          detail={partial[0] ? `${partial[0].supplierName} · lines still to come` : 'None'}
        />
        <StatTile
          label="We owe suppliers"
          value={formatMoney(owedMinor)}
          detail={`${dueSoon} unpaid bill${dueSoon === 1 ? '' : 's'}`}
        />
      </div>
      <PurchasingTabs />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          <button type="button" className={chip(!status)} onClick={() => setFilter(null)}>
            All {orders.length}
          </button>
          {FILTERS.map((s) => (
            <button
              key={s}
              type="button"
              className={chip(status === s)}
              onClick={() => setFilter(s)}
            >
              {PO_LABEL[s]} {count(s)}
            </button>
          ))}
        </div>
        <Input
          aria-label="Search orders"
          placeholder="Search orders"
          className="max-w-20"
          defaultValue={params.get('q') ?? ''}
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set('q', e.target.value);
            else next.delete('q');
            setParams(next, { replace: true });
          }}
        />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Order</TableHead>
            <TableHead>Supplier</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Expected</TableHead>
            <TableHead className="text-right">Lines</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead>By</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="text-center text-muted-foreground">
                {orders.length === 0 ? 'No purchase orders yet.' : 'No orders match.'}
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((o) => (
            <TableRow key={o.id}>
              <TableCell className="font-medium">
                <Link to={`/purchasing/${o.id}`} className="hover:underline">
                  {poNumber(o.number)}
                </Link>
                <div className="text-body-sm font-normal text-muted-foreground">{locationName}</div>
              </TableCell>
              <TableCell>{o.supplierName}</TableCell>
              <TableCell>
                <StatusPill tone={PO_TONE[o.status]}>{PO_LABEL[o.status]}</StatusPill>
              </TableCell>
              <TableCell>
                {shortDate(o.expectedDate)}
                {overdue.has(o.id) ? (
                  <div className="text-body-sm text-warning">Overdue</div>
                ) : null}
              </TableCell>
              <TableCell className="text-right tabular-nums">{o.lineCount}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(o.totalMinor)}</TableCell>
              <TableCell>{o.createdByName ?? '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
