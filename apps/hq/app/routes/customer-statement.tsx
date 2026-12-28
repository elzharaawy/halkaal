import { movementSides, movementTitle } from '@tably/domain';
import {
  Button,
  Card,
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
import { Link, useSearchParams } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import { NotInSync } from '../components/books-check';
import { ExportMenu } from '../components/export-menu';
import { OrderLink } from '../components/order-panel';
import { RangeRow } from '../components/sales-report-bar';
import { loadStatement } from '../lib/debts.server';
import { FINANCE_RANGES } from '../lib/finance';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/customer-statement';

export const meta: Route.MetaFunction = () => [{ title: 'Statement · Tably HQ' }];
export const handle: PageHandle = {
  section: 'Reports · Customer ledger',
  title: 'Statement',
  titleFrom: (d) => {
    const data = d as { report?: { customer: { name: string } } } | undefined;
    return data?.report ? `Statement: ${data.report.customer.name}` : null;
  },
};

export async function loader({ request, context, params }: Route.LoaderArgs) {
  return loadStatement(request, context, params.customerId);
}

export default function CustomerStatementPage({ loaderData }: Route.ComponentProps) {
  const { report: s, range } = loaderData;
  const [params] = useSearchParams();
  const permissions = usePermissions();
  const canOpen = permissions.includes('customers:manage');
  const mayOpenInvoices = permissions.includes('invoices:view');
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <>
            {canOpen ? (
              <Button asChild variant="outline">
                <Link to={`/customers/${s.customer.id}`}>Open customer</Link>
              </Button>
            ) : null}
            <ExportMenu
              path={`/customers/${s.customer.id}/statement/export`}
              query={params.toString()}
              report={null}
            />
          </>
        }
      />
      <RangeRow ranges={FINANCE_RANGES} range={range} from={s.from} to={s.to}>
        <p className="text-body text-muted-foreground">{daysLabel(s.from, s.to)}</p>
      </RangeRow>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Opening" value={money(s.openingMinor)} detail={day(s.from)} />
        <StatTile
          label="Closing"
          value={money(s.closingMinor)}
          detail={s.closingMinor < 0 ? 'In credit' : day(s.to)}
        />
        <StatTile label="Not due yet" value={money(s.notDueMinor)} />
        <StatTile
          label="Late"
          value={money(s.lateMinor + s.veryLateMinor)}
          detail={
            s.veryLateMinor
              ? `${money(s.veryLateMinor)} over 30 days`
              : s.lateMinor
                ? 'Up to 30 days late'
                : 'Nothing late'
          }
        />
      </div>
      <NotInSync names={s.notInSync} />
      <Card role="region" aria-label="Movements" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Movements</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Where</TableHead>
              <TableHead className="text-right">Charged</TableHead>
              <TableHead className="text-right">Paid or taken off</TableHead>
              <TableHead className="text-right">Balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="font-semibold">
              <TableCell>{day(s.from)}</TableCell>
              <TableCell colSpan={4}>Opening balance</TableCell>
              <TableCell className="text-right tabular-nums">{money(s.openingMinor)}</TableCell>
            </TableRow>
            {s.movements.map((m, i) => {
              const { addedMinor, takenOffMinor } = movementSides(m);
              const detail = [
                m.reason,
                m.byName ? `By ${m.byName}` : null,
                m.lateOf ? `Late, for ${day(m.lateOf)}` : null,
              ].filter(Boolean);
              return (
                <TableRow key={i}>
                  <TableCell>{day(m.day)}</TableCell>
                  <TableCell>
                    {m.invoiceId && mayOpenInvoices ? (
                      <Link
                        to={`/invoices/${m.invoiceId}`}
                        className="text-primary hover:underline"
                      >
                        {movementTitle(m)}
                      </Link>
                    ) : (
                      <OrderLink id={m.orderId}>{movementTitle(m)}</OrderLink>
                    )}
                    {detail.length ? (
                      <span className="block text-body-sm text-muted-foreground">
                        {detail.join(' · ')}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell>{m.locationName ?? '–'}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {addedMinor ? money(addedMinor) : ''}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {takenOffMinor ? money(takenOffMinor) : ''}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{money(m.balanceMinor)}</TableCell>
                </TableRow>
              );
            })}
            <TableRow className="font-semibold">
              <TableCell>{day(s.to)}</TableCell>
              <TableCell colSpan={4}>Closing balance</TableCell>
              <TableCell className="text-right tabular-nums">{money(s.closingMinor)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Card>
      {s.onOpenBillsMinor ? (
        <p className="text-body text-muted-foreground">
          Not counted yet: {money(s.onOpenBillsMinor)} on bills that are still open.
        </p>
      ) : null}
    </div>
  );
}
