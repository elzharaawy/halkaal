import { averageOf, type SectionReport } from '@tably/domain';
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
import { share } from '../lib/operations-report';
import { salesMoney } from '../lib/sales-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-sales-sections';

export const meta: Route.MetaFunction = () => [{ title: 'Revenue by section · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Revenue by section' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<SectionReport>(request, context, 'sales-sections');
}

const average = (minor: number, n: number) => {
  const a = averageOf(minor, n);
  return a === null ? '–' : formatMoney(a);
};

export default function SectionsPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  const sum = (f: (s: SectionReport['sections'][number]) => number) =>
    r.sections.reduce((n, s) => n + f(s), 0);
  const orders = sum((s) => s.orders);
  const covers = sum((s) => s.covers);
  const sold = sum((s) => s.soldMinor);
  const best = r.sections[0];
  const several = r.locations.length > 1;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tab="By section"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/sales/sections/export"
        report="sales-sections"
        note="by the area the table was in when the order was made"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Net sales"
          value={salesMoney(r.netMinor)}
          detail="After refunds, before tax"
        />
        <StatTile
          label="Best section"
          value={best?.name ?? '–'}
          detail={best ? salesMoney(best.netMinor) : 'No sales on these days'}
        />
        <StatTile
          label="Average order"
          value={average(sold, orders)}
          detail={`${orders.toLocaleString('en-US')} ${orders === 1 ? 'order' : 'orders'}, before refunds`}
        />
        <StatTile
          label="Average per cover"
          value={average(sold, covers)}
          detail={`${covers.toLocaleString('en-US')} covers`}
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Revenue by section">
          <TableHeader>
            <TableRow>
              <TableHead>Section</TableHead>
              {several ? <TableHead>Location</TableHead> : null}
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="text-right">Covers</TableHead>
              <TableHead className="text-right">Net sales</TableHead>
              <TableHead className="text-right">Share</TableHead>
              <TableHead className="text-right">Tax</TableHead>
              <TableHead className="text-right">Average order</TableHead>
              <TableHead className="text-right">Per cover</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.sections.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={several ? 9 : 8}
                  className="py-4 text-center text-muted-foreground"
                >
                  No sales on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.sections.map((s) => (
              <TableRow key={`${s.locationId}|${s.kind}|${s.name}`}>
                <TableCell className="font-medium">{s.name}</TableCell>
                {several ? <TableCell>{s.locationName}</TableCell> : null}
                <TableCell className="text-right tabular-nums">{s.orders}</TableCell>
                <TableCell className="text-right tabular-nums">{s.covers}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {salesMoney(s.netMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {share(s.netMinor, r.netMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{salesMoney(s.taxMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {average(s.soldMinor, s.orders)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {average(s.soldMinor, s.covers)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
