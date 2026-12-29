import { CASH_HELD_LABEL, type CashFlowReport } from '@tably/domain';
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
import { Check } from 'lucide-react';
import { Fragment } from 'react';
import { Link, useSearchParams } from 'react-router';
import { BooksCheck } from '../components/books-check';
import { chipClass, FinanceBar } from '../components/finance-bar';
import { useQueryLink } from '../components/sales-report-bar';
import { loadCashFlow } from '../lib/finance.server';
import { day, money } from '../lib/reports';
import { daysLabel } from '../lib/sales-report';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-cash-flow';

export const meta: Route.MetaFunction = () => [{ title: 'Cash flow · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Cash flow' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadCashFlow(request, context);
}

/** The cash accounts, each of which can be left out for one look. */
function CashAccounts({ accounts }: { accounts: CashFlowReport['accounts'] }) {
  const link = useQueryLink();
  const without = accounts.filter((a) => !a.included).map((a) => a.id);
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Cash accounts">
      <span className="text-body text-muted-foreground">Counts as cash</span>
      {accounts.map((a) => {
        const next = a.included ? [...without, a.id] : without.filter((id) => id !== a.id);
        const label = `${a.code} ${a.name}`;
        // One account always stays in.
        return a.included && without.length === accounts.length - 1 ? (
          <span key={a.id} className={chipClass(true)}>
            {label}
          </span>
        ) : (
          <Link
            key={a.id}
            to={link({ without: next.length ? next.join(',') : null })}
            aria-label={a.included ? `Leave out ${label}` : `Count ${label}`}
            className={chipClass(a.included)}
          >
            {a.included ? <Check aria-hidden className="mr-0.5 size-2" /> : null}
            {label}
          </Link>
        );
      })}
    </div>
  );
}

function Held({ label, held }: { label: string; held: CashFlowReport['opening'] }) {
  return (
    <>
      {(['cash', 'card'] as const).map((k) => (
        <TableRow key={k}>
          <TableCell>{CASH_HELD_LABEL[k]}</TableCell>
          <TableCell className="text-right tabular-nums">
            {money(k === 'cash' ? held.cashMinor : held.cardMinor)}
          </TableCell>
        </TableRow>
      ))}
      <TableRow className="bg-background font-semibold">
        <TableCell>{label}</TableCell>
        <TableCell className="text-right tabular-nums">{money(held.totalMinor)}</TableCell>
      </TableRow>
    </>
  );
}

export default function CashFlowPage({ loaderData }: Route.ComponentProps) {
  const { report: r, range, locationId, choices } = loaderData;
  const [params] = useSearchParams();
  const lineLink = (key: string) => {
    const q = new URLSearchParams(params);
    q.set('line', key);
    return `/finance/cash-flow/line?${q.toString()}`;
  };
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Cash flow"
        locationId={locationId}
        choices={choices}
        exported={{ path: '/finance/export/cash-flow', report: 'cash-flow' }}
        range={{ range, from: r.from, to: r.to }}
        aside={
          <p className="text-body-lg text-muted-foreground">
            {daysLabel(r.from, r.to)} · {r.locationName ?? 'consolidated'}
          </p>
        }
      />
      <CashAccounts accounts={r.accounts} />
      <div className="grid gap-2 md:grid-cols-4">
        <StatTile label="Opening cash" value={money(r.opening.totalMinor)} detail={day(r.from)} />
        <StatTile label="Cash in" value={money(r.inMinor)} detail="Entries that raised cash" />
        <StatTile label="Cash out" value={money(r.outMinor)} detail="Entries that lowered cash" />
        <StatTile label="Closing cash" value={money(r.closing.totalMinor)} detail={day(r.to)} />
      </div>
      <BooksCheck matches={r.matches}>
        {r.matches
          ? `Opening cash and every line add up to the cash accounts ${r.locationId ? 'of this location ' : ''}in the books: ${money(r.closing.totalMinor)}.`
          : `The lines do not add up to the cash accounts in the books (${money(r.closing.totalMinor)}). Nothing has been changed; tell support.`}
      </BooksCheck>
      <Card role="region" aria-label="Statement" className="overflow-hidden">
        <CardHeader className="border-b">
          <CardTitle>Statement</CardTitle>
          <p className="text-body-sm text-muted-foreground">
            Click a line for its entries. Moving money between cash accounts is not shown.
          </p>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Line</TableHead>
              <TableHead className="text-right">{daysLabel(r.from, r.to)}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <Held label="Opening cash" held={r.opening} />
            {r.sections.map((s) => (
              <Fragment key={s.key}>
                <TableRow className="font-semibold">
                  <TableCell colSpan={2}>{s.label}</TableCell>
                </TableRow>
                {s.lines.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={2} className="pl-4 text-muted-foreground">
                      Nothing on these days
                    </TableCell>
                  </TableRow>
                ) : null}
                {s.lines.map((l) => (
                  <TableRow key={l.key}>
                    <TableCell className="pl-4">
                      <Link to={lineLink(l.key)} className="text-primary hover:underline">
                        {l.label}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(l.amountMinor)}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow className="font-semibold">
                  <TableCell>Total {s.label.toLowerCase()}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(s.totalMinor)}</TableCell>
                </TableRow>
              </Fragment>
            ))}
            <Held label="Closing cash" held={r.closing} />
          </TableBody>
        </Table>
      </Card>
      {r.noVenue.entries > 0 ? (
        <p className="text-body text-muted-foreground">
          {r.locationId
            ? `Not here: ${money(r.noVenue.changeMinor)} on entries of no location. They show under all locations only.`
            : `${money(r.noVenue.changeMinor)} of the change is on entries of no location: it shows under all locations only.`}
        </p>
      ) : null}
      <p className="text-body text-muted-foreground">
        What an account counts as (cash, operating, investing or financing) is chosen in the{' '}
        <Link to="/finance/accounts" className="text-primary hover:underline">
          chart of accounts
        </Link>
        . Equipment bought on a supplier&apos;s bill is paid with the other bills, so it is under
        operating; equipment paid from the bank is under investing.
      </p>
    </div>
  );
}
