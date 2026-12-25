import { formatMinor, hoursLabel, type LabourReport } from '@tably/domain';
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
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-labour';

export const meta: Route.MetaFunction = () => [{ title: 'Labour · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Labour' };

const LABOUR_TABS = [{ label: 'Labour', to: '/reports/labour' }] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<LabourReport>(request, context, 'labour-report');
}

const pct = (ppm: number | null) => (ppm === null ? '–' : `${(ppm / 10_000).toFixed(1)}%`);
const signedHours = (s: number) => `${s > 0 ? '+' : s < 0 ? '−' : ''}${hoursLabel(Math.abs(s))}`;

export default function LabourReportPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  const t = r.totals;
  const own = r.costBasis === 'pay_rates';
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={LABOUR_TABS}
        tab="Labour"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/labour/export"
        report="labour"
        note="trading days"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Labour cost"
          value={formatMinor(t.costMinor)}
          detail={own ? 'Gross pay estimate' : "At job roles' standard rates"}
        />
        <StatTile label="Net sales" value={formatMinor(t.netSalesMinor)} detail="From the books" />
        <StatTile
          label="Labour %"
          value={pct(t.labourPpm)}
          detail={
            t.targetPpm === null ? 'Targets differ by location' : `Target ${pct(t.targetPpm)}`
          }
        />
        <StatTile
          label="Sales per labour hour"
          value={t.salesPerLabourHourMinor === null ? '–' : formatMinor(t.salesPerLabourHourMinor)}
          detail={`${hoursLabel(t.seconds)} hours`}
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Labour by job role">
          <TableHeader>
            <TableRow>
              <TableHead>Job role</TableHead>
              <TableHead className="text-right">Hours</TableHead>
              <TableHead className="text-right">Overtime</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead className="text-right">% of sales</TableHead>
              <TableHead className="text-right">Rota hours</TableHead>
              <TableHead className="text-right">Difference</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.byRole.length === 0 && !r.salaried?.people ? (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-muted-foreground">
                  No time clocked or shifts published on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.byRole.map((x) => (
              <TableRow key={x.jobRoleId ?? 'none'}>
                <TableCell className="font-medium">{x.name}</TableCell>
                <TableCell className="text-right tabular-nums">{hoursLabel(x.seconds)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {hoursLabel(x.overtimeSeconds)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMinor(x.costMinor)}
                  {x.unpricedSeconds > 0 ? (
                    <span className="block text-caption text-warning">
                      {hoursLabel(x.unpricedSeconds)} h without a rate
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{pct(x.salesPpm)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {hoursLabel(x.rotaSeconds)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {signedHours(x.seconds - x.rotaSeconds)}
                </TableCell>
              </TableRow>
            ))}
            {r.salaried && r.salaried.people > 0 ? (
              <TableRow>
                <TableCell className="font-medium">Salaried</TableCell>
                <TableCell className="text-right">–</TableCell>
                <TableCell className="text-right">–</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMinor(r.salaried.costMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {pct(r.salaried.salesPpm)}
                </TableCell>
                <TableCell className="text-right">–</TableCell>
                <TableCell className="text-right">–</TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      {r.byLocation.length > 1 ? (
        <Card className="overflow-hidden p-0">
          <Table aria-label="Labour by location">
            <TableHeader>
              <TableRow>
                <TableHead>Location</TableHead>
                <TableHead className="text-right">Hours</TableHead>
                <TableHead className="text-right">Overtime</TableHead>
                <TableHead className="text-right">Cost</TableHead>
                <TableHead className="text-right">Net sales</TableHead>
                <TableHead className="text-right">Labour %</TableHead>
                <TableHead className="text-right">Target</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.byLocation.map((l) => (
                <TableRow key={l.locationId}>
                  <TableCell className="font-medium">{l.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{hoursLabel(l.seconds)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {hoursLabel(l.overtimeSeconds)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMinor(l.costMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMinor(l.netSalesMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{pct(l.labourPpm)}</TableCell>
                  <TableCell className="text-right tabular-nums">{pct(l.targetPpm)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
      <Card className="overflow-hidden p-0">
        <Table aria-label="Labour by day">
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead className="text-right">Hours</TableHead>
              <TableHead className="text-right">Rota hours</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead className="text-right">Net sales</TableHead>
              <TableHead className="text-right">Labour %</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.byDay.map((d) => (
              <TableRow key={d.day}>
                <TableCell>{d.day}</TableCell>
                <TableCell className="text-right tabular-nums">{hoursLabel(d.seconds)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {hoursLabel(d.rotaSeconds)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMinor(d.costMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMinor(d.netSalesMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{pct(d.labourPpm)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <p className="text-body-sm text-muted-foreground">
        {own
          ? 'Hourly cost from clocked time (the timesheets’ rounding, breaks and overtime) at people’s pay rates; salaried staff at their yearly pay spread over the days. Payroll taxes come from the payroll provider once a pay run is posted.'
          : 'Hourly cost from clocked time (the timesheets’ rounding, breaks and overtime) at each job role’s standard rate, not people’s own pay, and without salaries: only payroll sees those.'}{' '}
        Rota hours are the published shifts.
      </p>
    </div>
  );
}
