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
import { PageHeader, usePermissions } from '../components/bits';
import { BooksCheck, NotInSync } from '../components/books-check';
import { ExportMenu } from '../components/export-menu';
import { RangeRow } from '../components/sales-report-bar';
import { loadStaffCreditReport } from '../lib/debts.server';
import { FINANCE_RANGES } from '../lib/finance';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-staff-credit';

export const meta: Route.MetaFunction = () => [{ title: 'Staff credit report · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Finance', title: 'Staff credit report' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadStaffCreditReport(request, context);
}

const some = (minor: number) => (minor ? money(minor) : '–');
const COLUMNS = ['Opening', 'New', 'Refunded', 'Paid back', 'Written off', 'Moved', 'Closing'];

export default function StaffCreditReportPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range } = loaderData;
  const [params] = useSearchParams();
  const may = usePermissions().includes('staff_credit:manage');
  const { totals: t, books } = r;
  const account = r.account ? <AccountName account={r.account} /> : 'account 1060';
  const wages = (minor: number) =>
    minor ? (
      <span className="block text-body-sm text-muted-foreground">
        {money(minor)} of it from wages
      </span>
    ) : null;
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <ExportMenu path="/reports/staff-credit/export" query={params.toString()} report={null} />
        }
      />
      <RangeRow ranges={FINANCE_RANGES} range={range} from={r.from} to={r.to}>
        <p className="text-body text-muted-foreground">
          {daysLabel(r.from, r.to)} · by the day in the books · all locations
        </p>
      </RangeRow>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={`Owed before ${day(r.from)}`}
          value={money(t.openingMinor)}
          detail="Opening"
        />
        <StatTile
          label="New bills"
          value={money(t.chargedMinor - t.refundedMinor)}
          detail="Refunds taken off"
        />
        <StatTile
          label="Paid back"
          value={money(t.paidMinor)}
          detail={t.wagesMinor ? `${money(t.wagesMinor)} of it from wages` : 'None from wages'}
        />
        <StatTile
          label={`Owed on ${day(r.to)}`}
          value={money(t.closingMinor)}
          detail={t.lateMinor ? `${money(t.lateMinor)} of it late` : 'Nothing late'}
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
      <Card role="region" aria-label="By person" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>By person</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Who</TableHead>
              {COLUMNS.map((c) => (
                <TableHead key={c} className="text-right">
                  {c}
                </TableHead>
              ))}
              <TableHead className="text-right">Limit</TableHead>
              <TableHead>Oldest due</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={10} className="py-4 text-center text-muted-foreground">
                  Nobody on the staff owed anything on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((x) => (
              <TableRow key={x.id} className="tabular-nums">
                <TableCell>
                  {may ? (
                    <Link
                      to={`/staff/credit/${x.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {x.name}
                    </Link>
                  ) : (
                    x.name
                  )}
                </TableCell>
                <TableCell className="text-right">{money(x.openingMinor)}</TableCell>
                <TableCell className="text-right">{some(x.chargedMinor)}</TableCell>
                <TableCell className="text-right">{some(-x.refundedMinor)}</TableCell>
                <TableCell className="text-right">
                  {some(-x.paidMinor)}
                  {wages(x.wagesMinor)}
                </TableCell>
                <TableCell className="text-right">{some(-x.writtenOffMinor)}</TableCell>
                <TableCell className="text-right">{some(x.movedMinor)}</TableCell>
                <TableCell className="text-right font-medium">
                  {money(x.closingMinor)}
                  {x.paidBackMinor ? (
                    <span className="block text-body-sm font-normal text-muted-foreground">
                      After {money(x.paidBackMinor)} credit paid out
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right">{money(x.limitMinor)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {x.oldestDueOn ? day(x.oldestDueOn) : '–'}
                  {x.lateMinor ? (
                    <span className="block text-body-sm text-danger">
                      {money(x.lateMinor)} late
                    </span>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
            {r.rows.length > 0 ? (
              <TableRow className="font-semibold tabular-nums">
                <TableCell>Total</TableCell>
                {[
                  t.openingMinor,
                  t.chargedMinor,
                  -t.refundedMinor,
                  -t.paidMinor,
                  -t.writtenOffMinor,
                  t.movedMinor,
                  t.closingMinor,
                ].map((v, i) => (
                  <TableCell key={COLUMNS[i]} className="text-right">
                    {money(v || 0)}
                  </TableCell>
                ))}
                <TableCell colSpan={2} />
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
