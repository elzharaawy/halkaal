import type { ComplimentaryReport } from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatTile,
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
import type { Route } from './+types/reports-operations-complimentary';

export const meta: Route.MetaFunction = () => [{ title: 'Complimentary · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Operations', title: 'Complimentary' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<ComplimentaryReport>(request, context, 'complimentary');
}

function Totals({ title, rows }: { title: string; rows: ComplimentaryReport['byItem'] }) {
  return (
    <Card role="region" aria-label={title}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-1">
        {rows.length === 0 ? <p className="text-muted-foreground">Nothing given free.</p> : null}
        {rows.map((t) => (
          <div key={t.name} className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate">{t.name}</span>
            <span className="shrink-0 tabular-nums">
              <span className="text-muted-foreground">{t.quantity} · </span>
              {formatMoney(t.amountMinor)}
            </span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export default function ComplimentaryPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Complimentary"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/complimentary"
        report="complimentary"
      />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Given free"
          value={formatMoney(r.amountMinor)}
          detail="At menu price before tax; not in sales, and no tax is due"
        />
        <StatTile
          label="Items"
          value={String(r.quantity)}
          detail={`On ${r.bills} bill${r.bills === 1 ? '' : 's'} closed on these days`}
        />
        <StatTile
          label="Cost of ingredients"
          value={formatMoney(r.costMinor)}
          detail="Account 5110, from the recipes, once stock is counted"
        />
      </div>
      <div className="grid gap-2 lg:grid-cols-3">
        <Totals title="By item" rows={r.byItem} />
        <Totals title="By reason" rows={r.byReason} />
        <Totals title="By staff member" rows={r.byStaff} />
      </div>
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Item</TableHead>
              <TableHead className="text-right">Menu price</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>By</TableHead>
              <TableHead>Approved by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  Nothing was given free on these days.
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
                  {x.item} × {x.quantity}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(x.amountMinor)}
                </TableCell>
                <TableCell>{x.reason}</TableCell>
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
