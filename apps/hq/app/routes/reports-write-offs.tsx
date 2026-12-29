import { agreedBy, journalRef, WRITE_OFF_ANSWER, type WriteOffRow } from '@tably/domain';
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
import { Link, useSearchParams } from 'react-router';
import { AccountName } from '../components/account-name';
import { PageHeader, usePermissions } from '../components/bits';
import { BooksCheck, NotInSync } from '../components/books-check';
import { DebtorLink } from '../components/credit-account';
import { ExportMenu } from '../components/export-menu';
import { useClock } from '../components/location-clock';
import { RangeRow } from '../components/sales-report-bar';
import { AgreeDialog, TurnDownDialog } from '../components/write-offs';
import { customerAction } from '../lib/customers.server';
import { loadWriteOffs } from '../lib/debts.server';
import { FINANCE_RANGES } from '../lib/finance';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-write-offs';

export const meta: Route.MetaFunction = () => [{ title: 'Write-off register · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Finance', title: 'Write-off register' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadWriteOffs(request, context);
}
export async function action({ request, context }: Route.ActionArgs) {
  return customerAction(request, context);
}

function Agreed({ row: r }: { row: WriteOffRow }) {
  const clock = useClock();
  if (!r.agreed) return <span className="text-muted-foreground">{agreedBy(r)}</span>;
  if (r.agreed.ownApproval) return <StatusPill tone="warning">{agreedBy(r)}</StatusPill>;
  return (
    <>
      {r.agreed.name}
      <span className="block text-body-sm text-muted-foreground">{clock.dayTime(r.agreed.at)}</span>
    </>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function WriteOffsPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range } = loaderData;
  const [params] = useSearchParams();
  const clock = useClock();
  const permissions = usePermissions();
  const decides = permissions.includes('customers:write_off');
  const { totals: t, books } = r;
  const undone = r.rows.filter((x) => x.undo).length;
  const account = r.account ? <AccountName account={r.account} /> : 'account 6600';
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <ExportMenu path="/reports/write-offs/export" query={params.toString()} report={null} />
        }
      />
      <RangeRow ranges={FINANCE_RANGES} range={range} from={r.from} to={r.to}>
        <p className="text-body text-muted-foreground">
          {daysLabel(r.from, r.to)} · by the day in the books · all locations
        </p>
      </RangeRow>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Written off"
          value={money(t.writtenOffMinor)}
          detail={count(r.rows.length - undone, 'debt given up', 'debts given up')}
        />
        <StatTile label="Undone" value={money(t.undoneMinor)} detail={count(undone, 'write-off')} />
        <StatTile label="Cost" value={money(t.costMinor)} detail="Written off, less undone" />
        <StatTile
          label="Waiting"
          value={money(r.waiting.reduce((n, x) => n + x.amountMinor, 0))}
          detail={count(r.waiting.length, 'request')}
        />
      </div>
      {r.waiting.length ? <NotInSync names={r.notInSync} /> : null}
      <BooksCheck matches={books.matches}>
        {books.matches ? (
          <>
            {money(books.registerMinor)} in this register and {money(books.typedMinor)} typed by
            hand equal the {money(books.balanceMinor)} on {account}.
          </>
        ) : (
          <>
            {money(books.registerMinor)} in this register and {money(books.typedMinor)} typed by
            hand, but {money(books.balanceMinor)} on {account}. Nothing has been changed; tell
            support.
          </>
        )}
      </BooksCheck>
      {r.waiting.length ? (
        <Card role="region" aria-label="Waiting for a second person" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Waiting for a second person</CardTitle>
            <p className="text-body-sm text-muted-foreground">
              Nothing is written off until somebody else agrees.
            </p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asked</TableHead>
                <TableHead>Who owed it</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Asked by</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>
                  <span className="sr-only">Answer</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.waiting.map((x) => (
                <TableRow key={x.id}>
                  <TableCell className="whitespace-nowrap">{clock.dayTime(x.askedAt)}</TableCell>
                  <TableCell>
                    <DebtorLink id={x.customerId} name={x.customerName} staff={x.staff} />
                    <span className="block text-body-sm text-muted-foreground">
                      Owes {money(x.owedNowMinor)}
                    </span>
                  </TableCell>
                  <TableCell>{x.reason}</TableCell>
                  <TableCell>{x.askedByName}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(x.amountMinor)}</TableCell>
                  <TableCell>
                    {decides && !x.ownDebt && (!x.mine || (r.alone && !x.staff)) ? (
                      <div className="flex justify-end gap-1">
                        <TurnDownDialog request={x} />
                        <AgreeDialog
                          request={x}
                          account={r.account}
                          owedOn={x.staff ? r.staffOwedOn : r.owedOn}
                          alone={r.alone && !x.staff}
                        />
                      </div>
                    ) : (
                      <span className="block text-right text-body-sm text-muted-foreground">
                        {x.ownDebt
                          ? 'You owe this: somebody else agrees'
                          : x.mine
                            ? 'You asked: somebody else agrees'
                            : 'Waits for an owner'}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
      <Card role="region" aria-label="Written off" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Written off</CardTitle>
          <p className="text-body-sm text-muted-foreground">Each on its day in the books.</p>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>Who owed it</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Asked by</TableHead>
              <TableHead>Agreed by</TableHead>
              <TableHead>Entry</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-4 text-center text-muted-foreground">
                  No debt was written off on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((x) => (
              <TableRow key={x.entryId}>
                <TableCell className="whitespace-nowrap">{day(x.day)}</TableCell>
                <TableCell>
                  <DebtorLink id={x.customerId} name={x.customerName} staff={x.staff} />
                </TableCell>
                {x.undo ? (
                  <>
                    <TableCell>
                      Write-off of {day(x.writtenOffOn)} undone: {x.undone?.reason}
                    </TableCell>
                    <TableCell colSpan={2}>
                      Undone by {x.undone?.name}
                      {x.undone ? (
                        <span className="block text-body-sm text-muted-foreground">
                          {clock.dayTime(x.undone.at)}
                        </span>
                      ) : null}
                    </TableCell>
                  </>
                ) : (
                  <>
                    <TableCell>{x.reason}</TableCell>
                    <TableCell>
                      {x.asked.name}
                      <span className="block text-body-sm text-muted-foreground">
                        {clock.dayTime(x.asked.at)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Agreed row={x} />
                    </TableCell>
                  </>
                )}
                <TableCell className="whitespace-nowrap tabular-nums">
                  {permissions.includes('finance:view') ? (
                    <Link
                      to={`/finance/journal/${x.entryId}`}
                      className="text-primary hover:underline"
                    >
                      {journalRef(x.entryNo)}
                    </Link>
                  ) : (
                    journalRef(x.entryNo)
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{money(x.amountMinor)}</TableCell>
              </TableRow>
            ))}
            {r.rows.length ? (
              <TableRow className="font-semibold">
                <TableCell colSpan={6}>Total</TableCell>
                <TableCell className="text-right tabular-nums">{money(t.costMinor)}</TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
      {r.closed.length ? (
        <Card role="region" aria-label="Turned down or taken back" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Turned down or taken back</CardTitle>
            <p className="text-body-sm text-muted-foreground">Nothing was posted for these.</p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asked</TableHead>
                <TableHead>Who owed it</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Asked by</TableHead>
                <TableHead>Answer</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.closed.map((x) => (
                <TableRow key={x.id}>
                  <TableCell className="whitespace-nowrap">{clock.dayTime(x.askedAt)}</TableCell>
                  <TableCell>
                    <DebtorLink id={x.customerId} name={x.customerName} staff={x.staff} />
                  </TableCell>
                  <TableCell>{x.reason}</TableCell>
                  <TableCell>{x.askedByName}</TableCell>
                  <TableCell>
                    {WRITE_OFF_ANSWER[x.status]} by {x.decidedByName}
                    {x.decisionNote ? (
                      <span className="block text-body-sm text-muted-foreground">
                        “{x.decisionNote}”
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{money(x.amountMinor)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
