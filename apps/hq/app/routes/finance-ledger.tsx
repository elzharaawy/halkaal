import { ACCOUNT_TYPE_LABEL, addDays, journalSourceLabel, normalBalance } from '@tably/domain';
import {
  Card,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Link } from 'react-router';
import { FinanceBar } from '../components/finance-bar';
import { QuerySelect } from '../components/sales-report-bar';
import { balance, side, sourceTone } from '../lib/finance';
import { loadLedger } from '../lib/finance.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-ledger';

export const meta: Route.MetaFunction = () => [{ title: 'General ledger · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'General ledger' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadLedger(request, context);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export default function GeneralLedgerPage({ loaderData }: Route.ComponentProps) {
  const { ledger: gl, chart, range, locationId, choices } = loaderData;
  const a = gl.account;
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="General ledger"
        locationId={locationId}
        choices={choices}
        exported={{ path: '/finance/export/ledger', report: null }}
        range={{ range, from: gl.from, to: gl.to }}
        actions={
          <QuerySelect
            id="ledger-account"
            name="account"
            label="Account"
            value={a.id}
            options={chart.map((c) => ({
              value: c.id,
              label: `${c.code} ${c.name}${c.isActive ? '' : ' (archived)'}`,
            }))}
          />
        }
        aside={
          <p className="text-body-lg text-muted-foreground">
            {a.code} {a.name} · {ACCOUNT_TYPE_LABEL[a.type].toLowerCase()} · normal balance{' '}
            {normalBalance(a.type)}
          </p>
        }
      />
      <div className="grid gap-2 md:grid-cols-4">
        <StatTile
          label="Opening balance"
          value={balance(gl.openingMinor)}
          detail={day(addDays(gl.from, -1))}
        />
        <StatTile
          label="Debits"
          value={formatMoney(gl.debitMinor)}
          detail={plural(gl.debitLines, 'line')}
        />
        <StatTile
          label="Credits"
          value={formatMoney(gl.creditMinor)}
          detail={plural(gl.creditLines, 'line')}
        />
        <StatTile label="Closing balance" value={balance(gl.closingMinor)} detail={day(gl.to)} />
      </div>
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Entry</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Location</TableHead>
              <TableHead className="text-right">Debit</TableHead>
              <TableHead className="text-right">Credit</TableHead>
              <TableHead className="text-right">Balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="font-semibold">
              <TableCell colSpan={3} />
              <TableCell>Opening balance</TableCell>
              <TableCell colSpan={3} />
              <TableCell className="text-right tabular-nums">{balance(gl.openingMinor)}</TableCell>
            </TableRow>
            {gl.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-4 text-center text-muted-foreground">
                  Nothing posted to this account on these days.
                </TableCell>
              </TableRow>
            ) : null}
            {gl.rows.map((r, i) => (
              <TableRow key={`${r.entryId}-${i}`}>
                <TableCell className="whitespace-nowrap">{day(r.entryDate)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <Link to={`/finance/journal/${r.entryId}`} className="hover:underline">
                    {r.ref}
                  </Link>
                </TableCell>
                <TableCell>
                  <StatusPill tone={sourceTone(r.sourceType)}>
                    {journalSourceLabel(r.sourceType)}
                  </StatusPill>
                </TableCell>
                <TableCell>
                  {r.description}
                  {r.memo ? <span className="text-muted-foreground"> · {r.memo}</span> : null}
                </TableCell>
                <TableCell>{r.locationName ?? '–'}</TableCell>
                <TableCell className="text-right tabular-nums">{side(r.debitMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{side(r.creditMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{balance(r.balanceMinor)}</TableCell>
              </TableRow>
            ))}
            {gl.omitted > 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-2 text-center text-muted-foreground">
                  {plural(gl.omitted, 'older line')} not listed: choose fewer days to see them.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
