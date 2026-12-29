import { journalRef, WRITE_OFF_ANSWER, type CreditTransfer } from '@tably/domain';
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
import { PageHeader, usePermissions } from '../components/bits';
import { BooksCheck, NotInSync } from '../components/books-check';
import { DebtorLink } from '../components/credit-account';
import { AgreeTransfer, TurnDownTransfer } from '../components/credit-transfers';
import { ExportMenu } from '../components/export-menu';
import { useClock } from '../components/location-clock';
import { RangeRow } from '../components/sales-report-bar';
import { customerAction } from '../lib/customers.server';
import { loadTransfers } from '../lib/debts.server';
import { FINANCE_RANGES } from '../lib/finance';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/reports-credit-transfers';

export const meta: Route.MetaFunction = () => [{ title: 'Credit transfers · Tably HQ' }];
export const handle: PageHandle = { section: 'Reports · Finance', title: 'Credit transfers' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadTransfers(request, context);
}
export async function action({ request, context }: Route.ActionArgs) {
  return customerAction(request, context);
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Who may answer a waiting request, or why the reader does not. */
function answer(t: CreditTransfer, decides: boolean): string | null {
  if (t.party) return 'You are one of the two: somebody else agrees';
  if (t.mine) return 'You asked: somebody else agrees';
  return decides ? null : 'Waits for an owner';
}

export default function CreditTransfersPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range } = loaderData;
  const [params] = useSearchParams();
  const clock = useClock();
  const permissions = usePermissions();
  const decides = permissions.includes('credit:transfer');
  const { totals: t } = r;
  const moved = (staff: boolean) =>
    count(r.rows.filter((x) => !x.undo && x.staff === staff).length, 'transfer');
  const codes = r.accounts.map((a) => a.code);
  return (
    <div className="grid gap-3">
      <PageHeader
        actions={
          <ExportMenu
            path="/reports/credit-transfers/export"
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
          label="Moved between customers"
          value={money(t.customersMinor)}
          detail={moved(false)}
        />
        <StatTile label="Moved between staff" value={money(t.staffMinor)} detail={moved(true)} />
        <StatTile
          label="Undone"
          value={money(0 - t.undoneMinor || 0)}
          detail={count(r.rows.filter((x) => x.undo).length, 'transfer')}
        />
        <StatTile
          label="Waiting"
          value={money(r.waiting.reduce((n, x) => n + x.amountMinor, 0))}
          detail={count(r.waiting.length, 'request')}
        />
      </div>
      {r.waiting.length ? <NotInSync names={r.notInSync} /> : null}
      <BooksCheck matches={r.matches}>
        {r.matches
          ? `A transfer changes who owes, never how much is owed: these left account ${codes.join(' and account ')} as they were.`
          : 'An entry of one of these transfers changed how much is owed. Nothing has been changed; tell support.'}
      </BooksCheck>
      {r.waiting.length ? (
        <Card role="region" aria-label="Waiting for a second person" className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle>Waiting for a second person</CardTitle>
            <p className="text-body-sm text-muted-foreground">
              Nothing moves until somebody who is neither of the two agrees.
            </p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asked</TableHead>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Asked by</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>
                  <span className="sr-only">Answer</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.waiting.map((x) => {
                const why = answer(x, decides);
                return (
                  <TableRow key={x.id} className="tabular-nums">
                    <TableCell className="whitespace-nowrap">{clock.dayTime(x.askedAt)}</TableCell>
                    <TableCell>
                      <DebtorLink id={x.from.id} name={x.from.name} staff={x.staff} />
                      <span className="block text-body-sm text-muted-foreground">
                        Owes {money(x.from.owedMinor)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <DebtorLink id={x.to.id} name={x.to.name} staff={x.staff} />
                      <span className="block text-body-sm text-muted-foreground">
                        Owes {money(x.to.owedMinor)} of {money(x.to.limitMinor)}
                      </span>
                    </TableCell>
                    <TableCell>{x.reason}</TableCell>
                    <TableCell>{x.askedByName}</TableCell>
                    <TableCell className="text-right">{money(x.amountMinor)}</TableCell>
                    <TableCell>
                      {why ? (
                        <span className="block text-right text-body-sm text-muted-foreground">
                          {why}
                        </span>
                      ) : (
                        <div className="flex justify-end gap-1">
                          <TurnDownTransfer transfer={x} />
                          <AgreeTransfer
                            transfer={x}
                            account={r.accounts.find((a) => a.code === (x.staff ? '1060' : '1050'))}
                          />
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      ) : null}
      <Card role="region" aria-label="Moved" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Moved</CardTitle>
          <p className="text-body-sm text-muted-foreground">Each on its day in the books.</p>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>From</TableHead>
              <TableHead>To</TableHead>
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
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  No debt was moved on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {r.rows.map((x) => (
              <TableRow key={x.entryId} className="tabular-nums">
                <TableCell className="whitespace-nowrap">{day(x.day)}</TableCell>
                <TableCell>
                  <DebtorLink id={x.from.id} name={x.from.name} staff={x.staff} />
                </TableCell>
                <TableCell>
                  <DebtorLink id={x.to.id} name={x.to.name} staff={x.staff} />
                </TableCell>
                <TableCell>{x.undo ? `Undone: ${x.reason}` : x.reason}</TableCell>
                <TableCell>{x.askedByName}</TableCell>
                <TableCell>
                  {x.undo ? `Undone by ${x.byName}` : x.byName}
                  {!x.undo && x.undone ? (
                    <span className="block text-body-sm text-muted-foreground">Undone since</span>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">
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
                <TableCell className="text-right">{money(x.amountMinor)}</TableCell>
              </TableRow>
            ))}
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
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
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
                    <DebtorLink id={x.from.id} name={x.from.name} staff={x.staff} />
                  </TableCell>
                  <TableCell>
                    <DebtorLink id={x.to.id} name={x.to.name} staff={x.staff} />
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
