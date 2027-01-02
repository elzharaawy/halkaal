import {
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
import { AccountName } from '../components/account-name';
import { PageHeader } from '../components/bits';
import { BooksCheck, NotInSync } from '../components/books-check';
import { ExportMenu } from '../components/export-menu';
import { RangeRow } from '../components/sales-report-bar';
import { loadCustomerLedger } from '../lib/debts.server';
import { FINANCE_RANGES } from '../lib/finance';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-customer-ledger';

export const meta: Route.MetaFunction = () => [{ title: 'Customer ledger · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Finance', title: 'Customer ledger' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadCustomerLedger(request, context);
}

const some = (minor: number) => (minor ? money(minor) : '–');
const COLUMNS = ['Opening', 'Charged', 'Refunded', 'Paid', 'Written off', 'Paid back', 'Closing'];

export default function CustomerLedgerPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range } = loaderData;
  const [params] = useSearchParams();
  const { totals: t, books } = r;
  const days = params.toString() ? `?${params.toString()}` : '';
  const owing = r.rows.filter((x) => x.closingMinor > 0).length;
  const account = r.account ? <AccountName account={r.account} /> : 'account 1050';
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <ExportMenu
            path="/reports/customer-ledger/export"
            query={params.toString()}
            report={null}
          />
        }
      />
      <RangeRow ranges={FINANCE_RANGES} range={range} from={r.from} to={r.to}>
        <p className="text-body text-muted-foreground">
          {daysLabel(r.from, r.to)} · by the day in the books · all locations
        </p>
      </RangeRow>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Opening"
          value={money(t.openingMinor)}
          detail={`Owed before ${day(r.from)}`}
        />
        <StatTile
          label="Charged"
          value={money(t.chargedMinor)}
          detail={t.refundedMinor ? `Less ${money(t.refundedMinor)} refunded` : 'On bills'}
        />
        <StatTile
          label="Paid"
          value={money(t.paidMinor)}
          detail={t.writtenOffMinor ? `And ${money(t.writtenOffMinor)} written off` : undefined}
        />
        <StatTile
          label="Closing"
          value={money(t.closingMinor)}
          detail={`${owing} ${owing === 1 ? 'customer owes' : 'customers owe'}`}
        />
      </div>
      <NotInSync names={r.notInSync} />
      <BooksCheck matches={books.matches}>
        {books.matches ? (
          <>
            Opening and closing equal {account}: {money(books.openingMinor)} and{' '}
            {money(books.closingMinor)}.
          </>
        ) : (
          <>
            {account} says {money(books.openingMinor)} at the start and {money(books.closingMinor)}{' '}
            at the end. Nothing has been changed; tell support.
          </>
        )}
      </BooksCheck>
      <Card role="region" aria-label="By customer" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>By customer</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              {COLUMNS.map((c) => (
                <TableHead key={c} className="text-right">
                  {c}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  Nobody owed anything on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((x) => (
              <TableRow key={x.customerId ?? 'deleted'}>
                <TableCell>
                  {x.customerId ? (
                    <Link
                      to={`/customers/${x.customerId}/statement${days}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {x.name}
                    </Link>
                  ) : (
                    x.name
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{money(x.openingMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{some(x.chargedMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{some(-x.refundedMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{some(-x.paidMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {some(-x.writtenOffMinor)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{some(x.paidBackMinor)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {money(x.closingMinor)}
                </TableCell>
              </TableRow>
            ))}
            {r.rows.length > 0 ? (
              <TableRow className="font-semibold">
                <TableCell>Total</TableCell>
                {[
                  t.openingMinor,
                  t.chargedMinor,
                  -t.refundedMinor,
                  -t.paidMinor,
                  -t.writtenOffMinor,
                  t.paidBackMinor,
                  t.closingMinor,
                ].map((v, i) => (
                  <TableCell key={COLUMNS[i]} className="text-right tabular-nums">
                    {money(v || 0)}
                  </TableCell>
                ))}
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      {r.onOpenBillsMinor ? (
        <p className="text-body text-muted-foreground">
          Not counted yet: {money(r.onOpenBillsMinor)} on bills that are still open.
        </p>
      ) : null}
    </div>
  );
}
