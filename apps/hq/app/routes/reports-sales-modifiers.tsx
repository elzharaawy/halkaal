import { averageOf, type ModifierReport } from '@tably/domain';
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
import type { Route } from './+types/reports-sales-modifiers';

export const meta: Route.MetaFunction = () => [{ title: 'Modifier sales · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports', title: 'Modifier sales' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<ModifierReport>(request, context, 'sales-modifiers');
}

export default function ModifiersPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  const units = r.modifiers.reduce((n, m) => n + m.units, 0);
  const extra = r.modifiers.reduce((n, m) => n + m.extraMinor, 0);
  const most = r.modifiers.toSorted((a, b) => b.units - a.units)[0];
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tab="Modifiers"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/sales/modifiers/export"
        report="sales-modifiers"
        note="after refunds, without what was given free"
      />
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Modifiers sold" value={units.toLocaleString('en-US')} />
        <StatTile label="Extra revenue" value={salesMoney(extra)} detail="Before tax" />
        <StatTile
          label="Share of net sales"
          value={share(extra, r.netMinor)}
          detail={`of ${salesMoney(r.netMinor)}`}
        />
        <StatTile
          label="Chosen most"
          value={most?.name ?? '–'}
          detail={
            most
              ? `${most.units.toLocaleString('en-US')} ${most.units === 1 ? 'time' : 'times'}`
              : 'None on these days'
          }
        />
      </div>
      <Card className="overflow-hidden p-0">
        <Table aria-label="Modifier sales">
          <TableHeader>
            <TableRow>
              <TableHead>Modifier</TableHead>
              <TableHead>Group</TableHead>
              <TableHead className="text-right">Sold</TableHead>
              <TableHead className="text-right">Average extra</TableHead>
              <TableHead className="text-right">Extra revenue</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.modifiers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  No modifiers were sold on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.modifiers.map((m) => (
              <TableRow key={m.optionId}>
                <TableCell className="font-medium">{m.name}</TableCell>
                <TableCell>{m.groupName}</TableCell>
                <TableCell className="text-right tabular-nums">{m.units}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {m.units > 0 ? formatMoney(averageOf(m.extraMinor, m.units) ?? 0) : '–'}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {salesMoney(m.extraMinor)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
