import { FinanceBar } from '../components/finance-bar';
import { QuerySelect } from '../components/sales-report-bar';
import { StatementTable } from '../components/statement-table';
import { loadProfitLoss } from '../lib/finance.server';
import { dayLabel, profitLossExtras, profitLossLines } from '@tably/domain';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/finance-profit-loss';

export const meta: Route.MetaFunction = () => [{ title: 'Profit & loss · Tably HQ' }];
export const handle: PageHandle = { section: 'Finance', title: 'Profit & loss' };

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadProfitLoss(request, context);
}

export default function ProfitLossPage({ loaderData }: Route.ComponentProps) {
  const { report: p, range, locationId, choices, compare, by } = loaderData;
  const lines = profitLossLines(p);
  const extras = profitLossExtras(p);
  const where =
    by === 'location'
      ? 'by location'
      : locationId === 'all'
        ? 'all locations, consolidated'
        : (choices.find((c) => c.id === locationId)?.name ?? 'one location');
  const empty = p.sections.every((s) => s.rows.length === 0);
  const ledger = (accountId: string) =>
    `/finance/ledger?account=${accountId}&range=custom&from=${p.from}&to=${p.to}${p.locationId ? `&location=${p.locationId}` : ''}`;
  return (
    <div className="grid gap-3">
      <FinanceBar
        tab="Profit & loss"
        locationId={by === 'location' ? undefined : locationId}
        choices={choices}
        exported={{ path: '/finance/export/profit-loss', report: 'profit-loss' }}
        range={{ range, from: p.from, to: p.to }}
        actions={
          <>
            <QuerySelect
              id="pnl-by"
              name="by"
              label="Columns"
              value={by}
              options={[
                { value: 'period', label: 'Consolidated' },
                { value: 'location', label: 'By location' },
              ]}
            />
            {by === 'period' ? (
              <QuerySelect
                id="pnl-compare"
                name="compare"
                label="Compare with"
                value={compare}
                options={[
                  { value: 'previous', label: 'Previous period' },
                  { value: 'year', label: 'Same period last year' },
                  { value: 'none', label: 'No comparison' },
                ]}
              />
            ) : null}
          </>
        }
        aside={
          <p className="text-body-lg text-muted-foreground">
            {[by === 'period' ? p.columns[0]?.label : null, where, 'accrual basis']
              .filter(Boolean)
              .join(' · ')}
          </p>
        }
      />
      {p.fullCounts ? (
        <p className="rounded-lg bg-info-soft p-2 text-body">
          The inventory method is Audit: food cost is booked when every storage place of a venue is
          closed for the same day, and not with each sale.{' '}
          {p.fullCounts.length
            ? `Last full count by ${dayLabel(p.to)}: ${p.fullCounts
                .map((v) => `${v.name} ${v.day ? dayLabel(v.day) : 'none yet'}`)
                .join(', ')}.`
            : 'No venue keeps stock yet.'}
        </p>
      ) : null}
      <StatementTable
        columns={p.columns}
        lines={lines}
        extras={extras}
        ledgerPath={ledger}
        emptyText={empty ? 'Nothing posted to revenue or costs on these days.' : null}
      />
      <p className="text-body text-muted-foreground">
        Revenue less costs from the ledger; negative amounts are in parentheses.{' '}
        {by === 'location'
          ? 'Entries typed for the whole business, not one location, have their own column.'
          : null}
      </p>
    </div>
  );
}
