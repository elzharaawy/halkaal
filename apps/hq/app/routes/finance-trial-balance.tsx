import { ACCOUNT_TYPE_LABEL } from '@tably/domain';
import {
  Button,
  Card,
  cn,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Form, Link, useSearchParams } from 'react-router';
import { FinanceBar } from '../components/finance-bar';
import { selectClass } from '../components/po-form';
import { side } from '../lib/finance';
import { loadTrialBalance } from '../lib/finance.server';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-trial-balance';

export const meta: Route.MetaFunction = () => [{ title: 'Trial balance · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Trial balance' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadTrialBalance(request, context);
}

export default function TrialBalancePage({ loaderData }: Route.ComponentProps) {
  const { report: tb, locationId, choices } = loaderData;
  const [params] = useSearchParams();
  const where = choices.find((l) => l.id === locationId)?.name ?? 'All locations';
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Trial balance"
        locationId={locationId}
        choices={choices}
        exported={{ path: '/finance/export/trial-balance', report: null }}
        actions={
          <Form method="get" className="flex items-center gap-1">
            {[...params].map(([k, v]) =>
              k === 'asOf' ? null : <input key={k} type="hidden" name={k} value={v} />,
            )}
            <label htmlFor="tb-as-of" className="text-body text-muted-foreground">
              As of
            </label>
            <input
              id="tb-as-of"
              type="date"
              name="asOf"
              defaultValue={tb.asOf}
              className={cn(selectClass, 'w-auto')}
            />
            <Button type="submit" variant="outline">
              Show
            </Button>
          </Form>
        }
        aside={
          <>
            <p className="text-body-lg text-muted-foreground">
              {where} · every posted entry up to {day(tb.asOf)}
            </p>
            <StatusPill tone={tb.balanced ? 'success' : 'danger'}>
              {tb.balanced
                ? 'Balanced: debits = credits'
                : `Out of balance by ${formatMoney(Math.abs(tb.totalDebitMinor - tb.totalCreditMinor))}`}
            </StatusPill>
          </>
        }
      />
      <Card className="overflow-hidden p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Account</TableHead>
              <TableHead>Type</TableHead>
              <TableHead className="text-right">Debit</TableHead>
              <TableHead className="text-right">Credit</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tb.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  Nothing posted up to this day.
                </TableCell>
              </TableRow>
            ) : null}
            {tb.rows.map((r) => (
              <TableRow key={r.accountId}>
                <TableCell className="tabular-nums">{r.code}</TableCell>
                <TableCell>
                  <Link
                    to={`/finance/ledger?account=${r.accountId}${locationId === 'all' ? '' : `&location=${locationId}`}`}
                    className="hover:underline"
                  >
                    {r.name}
                  </Link>
                </TableCell>
                <TableCell>{ACCOUNT_TYPE_LABEL[r.type]}</TableCell>
                <TableCell className="text-right tabular-nums">{side(r.debitMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{side(r.creditMinor)}</TableCell>
              </TableRow>
            ))}
            <TableRow className="font-semibold">
              <TableCell />
              <TableCell>Total</TableCell>
              <TableCell />
              <TableCell className="text-right tabular-nums">
                {formatMoney(tb.totalDebitMinor)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(tb.totalCreditMinor)}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
