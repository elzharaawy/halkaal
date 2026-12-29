import {
  ORDER_CHANNELS,
  ORDER_LIST_STATUS_LABEL,
  ORDER_LIST_STATUSES,
  ORDER_TYPE_LABEL,
  SALES_CHANNEL_LABEL,
  type OrderListStatus,
} from '@tably/domain';
import {
  Card,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type BadgeTone,
} from '@tably/ui';
import { PageHeader } from '../components/bits';
import { ListSearch } from '../components/list-search';
import { OrderLink } from '../components/order-panel';
import { Pager } from '../components/pager';
import { QuerySelect, RangeRow } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { loadOrderList } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/orders';

export const meta: Route.MetaFunction = () => [{ title: 'Orders · Tably HQ' }];
export const handle: PageHandle = { section: 'Operations', title: 'Orders' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOrderList(request, context);
}

const TONE: Record<OrderListStatus, BadgeTone> = {
  open: 'info',
  paid: 'success',
  refunded: 'danger',
  void: 'neutral',
};

export default function OrdersPage({ loaderData }: Route.ComponentProps) {
  const { list, filters, range, locationId, choices } = loaderData;
  const every = Object.values(list.counts).reduce((n, c) => n + c, 0);
  const filtered = Object.values(filters).some(Boolean);
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Every order, by the trading day it was opened. Open one to see its bill."
        actions={
          choices.length > 1 ? (
            <QuerySelect
              id="orders-location"
              name="location"
              label="Location"
              value={locationId}
              options={[
                { value: 'all', label: 'All locations' },
                ...choices.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
          ) : null
        }
      />
      <RangeRow range={range} from={list.from} to={list.to}>
        <ListSearch id="orders-search" label="Search orders" placeholder="Order number or table" />
      </RangeRow>
      <div className="flex flex-wrap items-center gap-1">
        <QuerySelect
          key={`status-${filters.status}`}
          id="orders-status"
          name="status"
          label="Status"
          value={filters.status ?? ''}
          options={[
            { value: '', label: `All statuses (${every})` },
            ...ORDER_LIST_STATUSES.map((s) => ({
              value: s,
              label: `${ORDER_LIST_STATUS_LABEL[s]} (${list.counts[s]})`,
            })),
          ]}
        />
        <QuerySelect
          key={`type-${filters.type}`}
          id="orders-type"
          name="type"
          label="Type"
          value={filters.type ?? ''}
          options={[
            { value: '', label: 'Dine in and takeaway' },
            ...Object.entries(ORDER_TYPE_LABEL).map(([value, label]) => ({ value, label })),
          ]}
        />
        <QuerySelect
          key={`channel-${filters.channel}`}
          id="orders-channel"
          name="channel"
          label="Channel"
          value={filters.channel ?? ''}
          options={[
            { value: '', label: 'All channels' },
            ...ORDER_CHANNELS.map((value) => ({ value, label: SALES_CHANNEL_LABEL[value] })),
          ]}
        />
        <QuerySelect
          key={`staff-${filters.membershipId}`}
          id="orders-staff"
          name="staff"
          label="Opened by"
          value={filters.membershipId ?? ''}
          options={[
            { value: '', label: 'All staff' },
            ...list.staff.map((p) => ({ value: p.id, label: p.name })),
            ...(filters.membershipId && !list.staff.some((p) => p.id === filters.membershipId)
              ? [{ value: filters.membershipId, label: 'Nothing on these days' }]
              : []),
          ]}
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Orders">
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Opened</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Table</TableHead>
              <TableHead>Opened by</TableHead>
              <TableHead className="text-right">Covers</TableHead>
              <TableHead className="text-right">Items</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-4 text-center text-muted-foreground">
                  No orders {filtered ? 'match these filters' : 'on these days'}.
                </TableCell>
              </TableRow>
            ) : null}
            {list.rows.map((o) => (
              <TableRow key={o.id} className="[&>td]:py-1">
                <TableCell>
                  <OrderLink id={o.id}>#{o.orderNumber}</OrderLink>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {timeIn(o.openedAt, o.timezone)}
                </TableCell>
                <TableCell>{o.locationName}</TableCell>
                <TableCell>
                  {o.tableName ? `Table ${o.tableName}` : ORDER_TYPE_LABEL[o.type]}
                  {o.channel === 'online' ? (
                    <span className="block text-body-sm text-muted-foreground">Online order</span>
                  ) : null}
                </TableCell>
                <TableCell>{o.openedByName}</TableCell>
                <TableCell className="text-right tabular-nums">{o.covers}</TableCell>
                <TableCell className="text-right tabular-nums">{o.items}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatMoney(o.totalMinor)}
                  {o.tipsMinor > 0 ? (
                    <span className="block text-body-sm font-normal text-muted-foreground">
                      + {formatMoney(o.tipsMinor)} tip
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  {o.mergedInto ? (
                    <StatusPill tone="neutral">Joined</StatusPill>
                  ) : (
                    <StatusPill tone={TONE[o.status]}>
                      {ORDER_LIST_STATUS_LABEL[o.status]}
                    </StatusPill>
                  )}
                  {o.mergedInto ? (
                    <span className="block text-body-sm text-muted-foreground">
                      Into{' '}
                      <OrderLink id={o.mergedInto.orderId}>#{o.mergedInto.orderNumber}</OrderLink>
                    </span>
                  ) : null}
                  {o.refundedMinor > 0 ? (
                    <span className="block text-body-sm text-muted-foreground tabular-nums">
                      {formatMoney(o.refundedMinor)} back
                    </span>
                  ) : o.balanceMinor > 0 && o.balanceMinor !== o.totalMinor ? (
                    <span className="block text-body-sm text-muted-foreground tabular-nums">
                      {formatMoney(o.balanceMinor)} to pay
                    </span>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Pager list={list} shown={list.rows.length} />
    </div>
  );
}
