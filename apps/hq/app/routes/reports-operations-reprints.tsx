import { orderPlace, reprintKind, reprintPlace, type KitchenReprintsReport } from '@tably/domain';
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
import { OrderLink } from '../components/order-panel';
import { OPS_TABS, SalesReportBar } from '../components/sales-report-bar';
import { timeIn } from '../lib/operations-report';
import { loadOperations } from '../lib/sales-report.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-operations-reprints';

export const meta: Route.MetaFunction = () => [{ title: 'Kitchen reprints · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Operations', title: 'Kitchen reprints' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadOperations<KitchenReprintsReport>(request, context, 'kitchen-reprints');
}

const count = (n: number) => (n === 0 ? '–' : String(n));
const has = (names: readonly string[]) => (names.length === 1 ? 'has' : 'have');

/** Venues that print nothing, or do not say so yet. */
function NotListed({ report: r }: { report: KitchenReprintsReport }) {
  if (r.noRelay.length + r.oldRelay.length === 0) return null;
  return (
    <div role="status" className="rounded-md bg-info-soft px-2 py-1.5 text-body">
      <strong className="font-medium">Not listed</strong>
      {r.noRelay.length ? (
        <p>
          {r.noRelay.join(', ')} {has(r.noRelay)} no Relay, so no kitchen printer.
        </p>
      ) : null}
      {r.oldRelay.length ? (
        <p>
          {r.oldRelay.join(', ')} {r.oldRelay.length === 1 ? 'needs' : 'need'} the newest Relay
          version.
        </p>
      ) : null}
    </div>
  );
}

export default function KitchenReprintsPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  return (
    <div className="grid gap-3">
      <SalesReportBar
        tabs={OPS_TABS}
        tab="Reprints"
        range={range}
        from={r.from}
        to={r.to}
        locationId={locationId}
        choices={choices}
        shown={r.locations}
        exportPath="/reports/operations/export/kitchen-reprints"
        report="kitchen-reprints"
      />
      <div className="grid gap-2 md:grid-cols-3">
        <StatTile
          label="Printed again"
          value={String(r.printed)}
          detail={`Of ${r.tickets} ${r.tickets === 1 ? 'ticket' : 'tickets'}`}
        />
        <StatTile
          label="Had printed before"
          value={String(r.hadPrinted)}
          detail="Could be made twice"
        />
        <StatTile label="Printed late" value={String(r.late)} detail="The printer was off" />
      </div>
      <NotListed report={r} />
      <Card role="region" aria-label="By person" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>By person</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Who</TableHead>
              <TableHead className="text-right">Had printed before</TableHead>
              <TableHead className="text-right">Printed late</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.byPerson.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="py-4 text-center text-muted-foreground">
                  Nobody printed a ticket again on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.byPerson.map((p) => (
              <TableRow key={p.name}>
                <TableCell>{p.name}</TableCell>
                <TableCell className="text-right tabular-nums">{count(p.hadPrinted)}</TableCell>
                <TableCell className="text-right tabular-nums">{count(p.late)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {r.rows.length ? (
        <Card role="region" aria-label="Every ticket" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Every ticket</CardTitle>
            <p className="text-body-sm text-muted-foreground">Click an order to see it.</p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Order</TableHead>
                <TableHead>Station and items</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Where</TableHead>
                <TableHead>
                  <span className="sr-only">Printed</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.rows.map((x) => (
                <TableRow key={x.id}>
                  <TableCell className="whitespace-nowrap">{timeIn(x.at, x.timezone)}</TableCell>
                  <TableCell className="tabular-nums">
                    {x.orderMissing ? (
                      <>#{x.orderNumber}</>
                    ) : (
                      <OrderLink id={x.orderId}>#{x.orderNumber}</OrderLink>
                    )}
                    <span className="block text-body-sm text-muted-foreground">
                      {orderPlace({ type: x.orderType, tableName: x.tableName })}
                      {x.orderMissing ? ', not synced yet' : ''}
                    </span>
                  </TableCell>
                  <TableCell>
                    {x.stationName ?? 'No station'}
                    <span className="block text-body-sm text-muted-foreground">{x.items}</span>
                  </TableCell>
                  <TableCell>{x.reason}</TableCell>
                  <TableCell>{x.byName}</TableCell>
                  <TableCell>
                    {reprintPlace(x)}
                    <span className="block text-body-sm text-muted-foreground">
                      {x.locationName}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusPill tone={x.hadNotPrinted ? 'neutral' : 'warning'}>
                      {reprintKind(x)}
                    </StatusPill>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
