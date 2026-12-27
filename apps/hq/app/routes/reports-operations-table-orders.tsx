import {
  answerTime,
  TABLE_REQUEST_LABEL,
  type TableOrdersReport,
  type TableRequestStatus,
} from '@tably/domain';
import {
  Card,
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
import type { ComponentProps } from 'react';
import { OrderLink } from '../components/order-panel';
import { OPS_TABS, SalesReportBar } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { dayLabel, timeIn } from '../lib/operations-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-operations-table-orders';

export const meta: Route.MetaFunction = () => [{ title: 'Table orders · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Operations', title: 'Table orders' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<TableOrdersReport>(request, context, 'table-orders-report');
}

const TONE: Record<TableRequestStatus, ComponentProps<typeof StatusPill>['tone']> = {
  pending: 'warning',
  accepted: 'success',
  rejected: 'danger',
  expired: 'neutral',
};
const count = (n: number) => (n === 0 ? '–' : String(n));

export default function TableOrdersReportPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Table orders"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/table-orders-report"
        report="table-orders"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Requests"
          value={String(r.requests)}
          detail={
            r.waiting
              ? `${r.waiting} waiting now`
              : r.from === r.to
                ? dayLabel(r.from)
                : `${dayLabel(r.from)} – ${dayLabel(r.to)}`
          }
        />
        <StatTile
          label="Accepted"
          value={String(r.accepted)}
          detail={`${formatMoney(r.acceptedMinor)} with tax`}
        />
        <StatTile
          label="Rejected or no answer"
          value={String(r.rejected + r.expired)}
          detail={`${r.rejected} rejected, ${r.expired} not answered`}
        />
        <StatTile
          label="Time to accept"
          value={answerTime(r.averageAcceptSeconds)}
          detail="On average"
        />
      </div>
      <Card role="region" aria-label="By waiter" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>By waiter</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Who</TableHead>
              <TableHead className="text-right">Accepted</TableHead>
              <TableHead className="text-right">Rejected</TableHead>
              <TableHead className="text-right">Not answered</TableHead>
              <TableHead className="text-right">Time to accept</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.byWaiter.length + r.expired === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  Nobody has answered a table on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.byWaiter.map((w) => (
              <TableRow key={w.name}>
                <TableCell>{w.name}</TableCell>
                <TableCell className="text-right tabular-nums">{count(w.accepted)}</TableCell>
                <TableCell className="text-right tabular-nums">{count(w.rejected)}</TableCell>
                <TableCell className="text-right">–</TableCell>
                <TableCell className="text-right tabular-nums">
                  {answerTime(w.averageAcceptSeconds)}
                </TableCell>
              </TableRow>
            ))}
            {r.expired ? (
              <TableRow>
                <TableCell>Nobody</TableCell>
                <TableCell className="text-right">–</TableCell>
                <TableCell className="text-right">–</TableCell>
                <TableCell className="text-right tabular-nums">{r.expired}</TableCell>
                <TableCell className="text-right">–</TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      <Card role="region" aria-label="Requests" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Requests</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Sent</TableHead>
              <TableHead>Table</TableHead>
              <TableHead>Items</TableHead>
              <TableHead className="text-right">With tax</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Answered by</TableHead>
              <TableHead className="text-right">After</TableHead>
              <TableHead>Bill</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  No guest sent an order from a table on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((x) => (
              <TableRow key={x.id}>
                <TableCell className="whitespace-nowrap">{timeIn(x.at, x.timezone)}</TableCell>
                <TableCell>
                  <div className="font-medium">Table {x.tableName}</div>
                  <div className="text-body-sm text-muted-foreground">{x.locationName}</div>
                </TableCell>
                <TableCell>{x.items}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(x.totalMinor)}
                </TableCell>
                <TableCell>
                  <StatusPill tone={TONE[x.status]}>{TABLE_REQUEST_LABEL[x.status]}</StatusPill>
                  {x.rejectReason ? (
                    <div className="text-body-sm text-muted-foreground">{x.rejectReason}</div>
                  ) : null}
                </TableCell>
                <TableCell>{x.byName ?? '–'}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {answerTime(x.seconds)}
                </TableCell>
                <TableCell className="tabular-nums">
                  {x.orderId ? (
                    <OrderLink id={x.orderId}>#{x.orderNumber}</OrderLink>
                  ) : x.billMissing ? (
                    <span className="text-muted-foreground">Not synced yet</span>
                  ) : (
                    '–'
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
