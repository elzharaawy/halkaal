import {
  Card,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { SalesReportBar } from '../components/sales-report-bar';
import { formatMoney } from '../lib/money';
import { salesMoney } from '../lib/sales-report';
import { loadSalesStaff } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-sales-staff';

export const meta: Route.MetaFunction = () => [{ title: 'Sales by staff · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Sales by staff' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSalesStaff(request, context);
}

export default function SalesByStaffPage({ loaderData }: Route.ComponentProps) {
  const { report, range, locationId, choices } = loaderData;
  const sum = (f: (x: (typeof report.staff)[number]) => number) =>
    report.staff.reduce((t, x) => t + f(x), 0);
  const orders = sum((x) => x.orders);
  const net = sum((x) => x.netMinor);
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tab="By staff"
        range={range}
        from={report.from}
        to={report.to}
        locationId={locationId}
        choices={choices}
        shown={report.locations}
        exportPath="/reports/sales/staff/export"
        report="sales-staff"
        note="by who opened the order; tips by who took the payment"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Staff on sales" value={report.staff.filter((x) => x.orders > 0).length} />
        <StatTile label="Net sales" value={salesMoney(net)} detail="Before tax and refunds" />
        <StatTile
          label="Average order"
          value={formatMoney(orders ? Math.round(net / orders) : 0)}
          detail={`${orders.toLocaleString('en-US')} orders`}
        />
        <StatTile
          label="Tips"
          value={formatMoney(sum((x) => x.tipsMinor))}
          detail="Held to pay out"
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Staff</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="text-right">Covers</TableHead>
              <TableHead className="text-right">Net sales</TableHead>
              <TableHead className="text-right">Average order</TableHead>
              <TableHead className="text-right">Tips</TableHead>
              <TableHead className="text-right">Voids</TableHead>
              <TableHead className="text-right">Refunds</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.staff.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  Nothing sold on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {report.staff.map((x) => (
              <TableRow key={x.name}>
                <TableCell className="font-medium">{x.name}</TableCell>
                <TableCell className="text-right tabular-nums">{x.orders}</TableCell>
                <TableCell className="text-right tabular-nums">{x.covers}</TableCell>
                <TableCell className="text-right tabular-nums">{salesMoney(x.netMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {x.orders ? formatMoney(Math.round(x.netMinor / x.orders)) : '–'}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(x.tipsMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{x.voids}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {x.refunds ? `${x.refunds} · ${formatMoney(x.refundedMinor)}` : '0'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
