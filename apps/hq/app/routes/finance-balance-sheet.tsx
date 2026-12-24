import { FISCAL_MONTHS } from '@tably/domain';
import { Button, cn } from '@tably/ui';
import { AlertTriangle, Check } from 'lucide-react';
import { Form, useSearchParams } from 'react-router';
import { FinanceBar } from '../components/finance-bar';
import { selectClass } from '../components/po-form';
import { StatementTable } from '../components/statement-table';
import { loadBalanceSheet } from '../lib/finance.server';
import { balanceSheetLines } from '@tably/domain';
import { formatMoney } from '../lib/money';
import { day } from '../lib/reports';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-balance-sheet';

export const meta: Route.MetaFunction = () => [{ title: 'Balance sheet · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Balance sheet' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadBalanceSheet(request, context);
}

/** The last day of the month before a day ("Compare to 31 Oct" in the design). */
function previousMonthEnd(d: string): string {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7));
  return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

export default function BalanceSheetPage({ loaderData }: Route.ComponentProps) {
  const { report: b, asOf, compareTo, choices } = loaderData;
  const [params] = useSearchParams();
  const lines = balanceSheetLines(b);
  const off = b.balanced.findIndex((ok) => !ok);
  const balanced = off === -1;
  const ledger = (accountId: string) =>
    `/finance/ledger?account=${accountId}&range=custom&from=${asOf.slice(0, 4)}-01-01&to=${asOf}`;
  const suggest = previousMonthEnd(asOf);
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Balance sheet"
        choices={choices}
        exported={{ path: '/finance/export/balance-sheet', report: 'balance-sheet' }}
        actions={
          <Form method="get" className="flex flex-wrap items-center gap-1">
            {[...params].map(([k, v]) =>
              k === 'asOf' || k === 'compareTo' ? null : (
                <input key={k} type="hidden" name={k} value={v} />
              ),
            )}
            <label htmlFor="bs-as-of" className="text-body text-muted-foreground">
              As of
            </label>
            <input
              id="bs-as-of"
              type="date"
              name="asOf"
              defaultValue={asOf}
              className={cn(selectClass, 'w-auto')}
            />
            <label htmlFor="bs-compare" className="text-body text-muted-foreground">
              Compare to
            </label>
            <input
              id="bs-compare"
              type="date"
              name="compareTo"
              defaultValue={compareTo ?? suggest}
              className={cn(selectClass, 'w-auto')}
            />
            <Button type="submit" variant="outline">
              Show
            </Button>
          </Form>
        }
        aside={
          <p className="text-body-lg text-muted-foreground">
            As of {day(asOf)} · consolidated · fiscal year from{' '}
            {FISCAL_MONTHS[b.fiscalYearStartMonth - 1]}
          </p>
        }
      />
      <StatementTable columns={b.columns} lines={lines} ledgerPath={ledger} />
      <p
        role="status"
        className={cn(
          'flex items-center gap-1 rounded-md px-2 py-1.5 text-body',
          balanced ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger',
        )}
      >
        {balanced ? (
          <Check aria-hidden className="size-2 shrink-0" />
        ) : (
          <AlertTriangle aria-hidden className="size-2 shrink-0" />
        )}
        {balanced
          ? `Assets equal liabilities plus equity${b.columns.length > 1 ? ' on both dates' : ''}.`
          : `${b.columns[off]!.label}: out of balance by ${formatMoney(Math.abs(b.totalAssetsMinor[off]! - b.liabilitiesAndEquityMinor[off]!))}. The trial balance needs a look.`}
      </p>
      <p className="text-body text-muted-foreground">
        There is no year-end closing entry yet: the result of earlier fiscal years shows as retained
        earnings and this year&apos;s as the current year result.
      </p>
    </div>
  );
}
