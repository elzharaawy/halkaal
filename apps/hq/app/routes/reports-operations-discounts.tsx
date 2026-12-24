import type { DiscountsReport } from '@tably/domain';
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
import { OrderLink } from '../components/order-panel';
import { OPS_TABS, SalesReportBar } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-operations-discounts';

export const meta: Route.MetaFunction = () => [{ title: 'Discounts · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Operations', title: 'Discounts' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<DiscountsReport>(request, context, 'discounts-given');
}

function Totals({ title, rows }: { title: string; rows: DiscountsReport['byItem'] }) {
  return (
    <Card role="region" aria-label={title}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1">
        {rows.length === 0 ? <p className="text-muted-foreground">None.</p> : null}
        {rows.map((t) => (
          <div key={t.name} className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate">{t.name}</span>
            <span className="shrink-0 tabular-nums">
              <span className="text-muted-foreground">{t.count} · </span>
              {formatMoney(t.amountMinor)}
            </span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export default function DiscountsReportPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Discounts"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/discounts-given"
        report="discounts"
      />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Discounts"
          value={formatMoney(r.amountMinor)}
          detail={
            r.ledgerMinor === r.amountMinor
              ? 'Before tax · equals account 4900 in the books'
              : `Before tax · the books have ${formatMoney(r.ledgerMinor)} on account 4900`
          }
        />
        <StatTile
          label="Bills"
          value={String(r.bills)}
          detail={
            r.refundedMinor > 0
              ? `${formatMoney(r.givenMinor)} given, ${formatMoney(r.refundedMinor)} taken back by refunds`
              : 'Paid on these days with something off'
          }
        />
        <StatTile
          label="After the bill was asked for"
          value={String(r.afterBill)}
          detail="Worth a look: the guest may have paid the full price"
        />
      </div>
      <div className="grid gap-2 lg:grid-cols-2 xl:grid-cols-4">
        <Totals title="By discount" rows={r.byDiscount} />
        <Totals title="By item" rows={r.byItem} />
        <Totals title="By staff member" rows={r.byStaff} />
        <Totals title="By approver" rows={r.byApprover} />
      </div>
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Discount</TableHead>
              <TableHead>On</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>By</TableHead>
              <TableHead>Approved by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  No discounts on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((x, i) => (
              <TableRow key={`${x.orderId}-${i}`}>
                <TableCell className="whitespace-nowrap">{timeIn(x.at, x.timezone)}</TableCell>
                <TableCell className="tabular-nums">
                  <OrderLink id={x.orderId}>#{x.orderNumber}</OrderLink>
                </TableCell>
                <TableCell>
                  {x.discount}{' '}
                  {x.afterBill ? <StatusPill tone="warning">After the bill</StatusPill> : null}
                </TableCell>
                <TableCell>{x.item ?? 'Whole bill'}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(x.amountMinor)}
                </TableCell>
                <TableCell>{x.reason ?? '–'}</TableCell>
                <TableCell>{x.byName}</TableCell>
                <TableCell>{x.approvedByName ?? '–'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
