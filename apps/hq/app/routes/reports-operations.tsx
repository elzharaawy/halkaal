import type { CoversReport } from '@tably/domain';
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
import { HourBars } from '../components/hour-bars';
import { OPS_TABS, SalesReportBar } from '../components/sales-report-bar';
import { dayLabel, duration } from '../lib/operations-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-operations';

export const meta: Route.MetaFunction = () => [{ title: 'Covers & table turns · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Reports · Operations',
  title: 'Covers & table turns',
};

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<CoversReport>(request, context, 'covers');
}

export default function CoversPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Covers & table turns"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/covers"
        report="covers"
        note="paid bills, by trading day"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Covers"
          value={r.covers.toLocaleString('en-US')}
          detail={`${r.orders.toLocaleString('en-US')} bills · ${r.coversPerOrder} per bill`}
        />
        <StatTile
          label="Bills with a table"
          value={r.tableOrders.toLocaleString('en-US')}
          detail={`${r.orders - r.tableOrders} without (takeaway, delivery, bar)`}
        />
        <StatTile
          label="Average time at table"
          value={r.averageTableSeconds === null ? '–' : duration(r.averageTableSeconds)}
          detail="Opened to paid"
        />
        <StatTile
          label="Turns per table / day"
          value={r.turnsPerTableDay.toFixed(1)}
          detail={`${r.tables} ${r.tables === 1 ? 'table' : 'tables'} · days with sales`}
        />
      </div>
      <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_372px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead className="text-right">Covers</TableHead>
                <TableHead className="text-right">Bills</TableHead>
                <TableHead className="text-right">Bills with a table</TableHead>
                <TableHead className="text-right">Average time at table</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.byDay.map((d) => (
                <TableRow key={d.day}>
                  <TableCell className="font-medium">{dayLabel(d.day)}</TableCell>
                  <TableCell className="text-right tabular-nums">{d.covers}</TableCell>
                  <TableCell className="text-right tabular-nums">{d.orders}</TableCell>
                  <TableCell className="text-right tabular-nums">{d.tableOrders}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {d.averageTableSeconds === null ? '–' : duration(d.averageTableSeconds)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Covers by hour</CardTitle>
            <span className="text-body-sm text-muted-foreground">bill opened</span>
          </CardHeader>
          <CardContent>
            <HourBars
              label="Covers by hour"
              values={r.byHour.map((h) => ({ hour: h.hour, value: h.covers }))}
              format={(v) => `${v} covers`}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
