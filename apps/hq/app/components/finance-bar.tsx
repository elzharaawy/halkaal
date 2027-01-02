import type { ReportKey } from '@tably/domain';
import { Button, cn, TabNav, tabNavItemActiveClass, tabNavItemClass } from '@tably/ui';
import type { ReactNode } from 'react';
import { Form, Link, useSearchParams } from 'react-router';
import { FINANCE_RANGES, type FinanceRange } from '../lib/finance';
import { PageHeader, usePermissions } from './bits';
import { ExportMenu } from './export-menu';
import { selectClass } from './po-form';
import { QuerySelect, useQueryLink } from './sales-report-bar';

/** Finance tabs (designs `general-ledger`, `trial-balance`, `Finance – Profit & loss`, `Finance – Balance sheet`). */
export const FINANCE_TABS = [
  { label: 'Chart of accounts', to: '/finance/accounts' },
  { label: 'Journal', to: '/finance/journal' },
  { label: 'General ledger', to: '/finance/ledger' },
  { label: 'Trial balance', to: '/finance/trial-balance' },
  { label: 'Profit & loss', to: '/finance/profit-loss' },
  { label: 'Balance sheet', to: '/finance/balance-sheet' },
  { label: 'Cash flow', to: '/finance/cash-flow', needs: 'finance:cash_flow' },
  { label: 'Expenses', to: '/finance/expenses' },
  { label: 'Bank, tax & tips', to: '/finance/bank' },
] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number]['label'];

export const chipClass = (active: boolean) =>
  cn(
    'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
    active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
  );

/**
 * Header of the finance pages: actions (account select, location select, Export), the tabs and, for ranged
 * pages, the range chips with dates for Custom… and a line on the right.
 */
export function FinanceBar({
  tab,
  description,
  locationId,
  choices,
  exported,
  actions,
  range,
  aside,
}: {
  tab: FinanceTab;
  description?: string;
  locationId?: string;
  choices?: readonly { id: string; name: string }[];
  /** Where the page's files come from, and its key among the schedulable reports (null = not one). */
  exported?: { path: string; report: ReportKey | null };
  actions?: ReactNode;
  range?: { range: FinanceRange; from: string; to: string };
  aside?: ReactNode;
}) {
  const [params] = useSearchParams();
  const link = useQueryLink();
  const permissions = usePermissions();
  // Tabs keep the location and the range, not page-specific filters.
  const keep = new URLSearchParams();
  for (const k of ['location', 'range', 'from', 'to'])
    if (params.get(k)) keep.set(k, params.get(k)!);
  const kept = keep.toString() ? `?${keep.toString()}` : '';
  return (
    <>
      <PageHeader
        description={description}
        actions={
          <>
            {actions}
            {choices && choices.length > 1 && locationId ? (
              <QuerySelect
                id="finance-location"
                name="location"
                label="Location"
                value={locationId}
                options={[
                  { value: 'all', label: 'All locations' },
                  ...choices.map((l) => ({ value: l.id, label: l.name })),
                ]}
              />
            ) : null}
            {exported ? (
              <ExportMenu
                path={exported.path}
                query={params.toString()}
                report={exported.report}
                locationId={locationId}
              />
            ) : null}
          </>
        }
      />
      {/* Nine tabs: smaller on a laptop so that they fit, sideways on anything narrower. */}
      <TabNav
        label="Finance"
        className="max-2xl:gap-2 max-2xl:[&>*]:text-body max-xl:overflow-x-auto max-xl:overflow-y-hidden max-xl:[&>*]:mb-0"
      >
        {FINANCE_TABS.filter((t) => !('needs' in t) || permissions.includes(t.needs)).map((t) => (
          <Link
            key={t.label}
            to={t.to + kept}
            aria-current={t.label === tab ? 'page' : undefined}
            className={cn(tabNavItemClass, t.label === tab && tabNavItemActiveClass)}
          >
            {t.label}
          </Link>
        ))}
      </TabNav>
      {range || aside ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {range ? (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Range">
              {FINANCE_RANGES.map((r) => (
                <Link
                  key={r.key}
                  to={link({
                    range: r.key,
                    from: r.key === 'custom' ? range.from : null,
                    to: r.key === 'custom' ? range.to : null,
                    offset: null,
                  })}
                  aria-current={range.range === r.key ? 'true' : undefined}
                  className={chipClass(range.range === r.key)}
                >
                  {r.label}
                </Link>
              ))}
              {range.range === 'custom' ? (
                <Form method="get" className="flex items-center gap-1">
                  {[...params].map(([k, v]) =>
                    k === 'from' || k === 'to' || k === 'offset' ? null : (
                      <input key={k} type="hidden" name={k} value={v} />
                    ),
                  )}
                  <label className="sr-only" htmlFor="finance-from">
                    From
                  </label>
                  <input
                    id="finance-from"
                    type="date"
                    name="from"
                    defaultValue={range.from}
                    className={cn(selectClass, 'w-auto')}
                  />
                  <label className="sr-only" htmlFor="finance-to">
                    To
                  </label>
                  <input
                    id="finance-to"
                    type="date"
                    name="to"
                    defaultValue={range.to}
                    className={cn(selectClass, 'w-auto')}
                  />
                  <Button type="submit" variant="outline" size="sm">
                    Show
                  </Button>
                </Form>
              ) : null}
            </div>
          ) : null}
          {aside}
        </div>
      ) : null}
    </>
  );
}
