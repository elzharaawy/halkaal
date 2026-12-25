import type { KitchenReport } from '@tably/domain';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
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
import { duration, share, signedClock, slotLabel } from '../lib/operations-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-operations-kitchen';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen times · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Operations', title: 'Kitchen times' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<KitchenReport>(request, context, 'kitchen-times');
}

export default function KitchenTimesPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  const diff =
    r.previousAverageSeconds === null ? null : r.all.averageSeconds - r.previousAverageSeconds;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Kitchen times"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/kitchen-times"
        report="kitchen-times"
        note={`sent to bumped, per ticket · warning from ${r.warnMinutes} min, late from ${r.lateMinutes} min`}
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Tickets"
          value={r.all.tickets.toLocaleString('en-US')}
          detail={`${r.stations.length} ${r.stations.length === 1 ? 'station' : 'stations'}`}
        />
        <StatTile
          label="Average ticket"
          value={r.all.tickets ? duration(r.all.averageSeconds) : '–'}
          detail={
            diff === null ? (
              'Nothing to compare with'
            ) : (
              <>
                <span className={cn(diff < 0 ? 'text-success' : diff > 0 ? 'text-danger' : '')}>
                  {signedClock(diff)}
                </span>{' '}
                vs the previous period
              </>
            )
          }
        />
        <StatTile
          label="90th percentile"
          value={r.all.tickets ? duration(r.all.p90Seconds) : '–'}
          detail="Nine in ten were faster"
        />
        <StatTile
          label={`Late (${r.lateMinutes} min +)`}
          value={share(r.all.late, r.all.tickets)}
          detail={`${r.all.late} tickets${r.latePeak ? ` · ${slotLabel(r.latePeak)} most` : ''}`}
        />
      </div>
      <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_372px]">
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Station</TableHead>
                <TableHead className="text-right">Tickets</TableHead>
                <TableHead className="text-right">Average</TableHead>
                <TableHead className="text-right">90th pct</TableHead>
                <TableHead className="text-right">Late</TableHead>
                <TableHead className="text-right">Slowest hour</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.stations.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                    No tickets were bumped on these days.
                  </TableCell>
                </TableRow>
              ) : null}
              {r.stations.map((s) => (
                <TableRow key={s.stationId ?? 'none'}>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.tickets}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {duration(s.averageSeconds)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {duration(s.p90Seconds)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {share(s.late, s.tickets)}
                  </TableCell>
                  <TableCell className="text-right">{slotLabel(s.slowest)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Average by hour</CardTitle>
            <span className="text-body-sm text-muted-foreground">minutes</span>
          </CardHeader>
          <CardContent>
            <HourBars
              label="Average ticket time by hour"
              values={r.byHour.map((h) => ({ hour: h.hour, value: h.averageSeconds }))}
              format={duration}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
