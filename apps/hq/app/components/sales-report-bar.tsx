import type { ReportKey } from '@tably/domain';
import { Button, cn, TabNav, tabNavItemActiveClass, tabNavItemClass } from '@tably/ui';
import type { ReactNode } from 'react';
import { Form, Link, useSearchParams, useSubmit } from 'react-router';
import { daysLabel, SALES_RANGES, type SalesRange } from '../lib/sales-report';
import { PageHeader } from './bits';
import { ExportMenu } from './export-menu';
import { selectClass } from './po-form';

/** The tabs of the sales reports (designs `sales-summary`, `sales-by-item`, `sales-by-staff`). */
export const SALES_TABS = [
  { label: 'Summary', to: '/reports/sales' },
  { label: 'By item', to: '/reports/sales/items' },
  { label: 'By staff', to: '/reports/sales/staff' },
  { label: 'By section', to: '/reports/sales/sections' },
  { label: 'Modifiers', to: '/reports/sales/modifiers' },
  { label: 'Payments', to: '/reports/payments' },
] as const;

/** The tabs of the operations reports (designs `kitchen-times`, `voids-refunds`). */
export const OPS_TABS = [
  { label: 'Covers & table turns', to: '/reports/operations' },
  { label: 'Kitchen times', to: '/reports/operations/kitchen' },
  { label: 'Voids & refunds', to: '/reports/operations/voids' },
  { label: 'Complimentary', to: '/reports/operations/complimentary' },
  { label: 'Discounts', to: '/reports/operations/discounts' },
  { label: 'Table orders', to: '/reports/operations/table-orders' },
  { label: 'Reprints', to: '/reports/operations/reprints' },
] as const;

/** What was bought, and what it leaves without a cost. */
export const BUYING_TABS = [
  { label: 'Purchasing spend', to: '/reports/purchasing' },
  { label: 'Items without a cost', to: '/reports/items-without-cost' },
] as const;

/** `?…` with some search params changed (null removes one). */
export function useQueryLink() {
  const [params] = useSearchParams();
  return (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) q.delete(k);
      else q.set(k, v);
    }
    return `?${q.toString()}`;
  };
}

/** A small GET form that keeps the other search params and submits when its select changes. */
export function QuerySelect({
  id,
  name,
  label,
  value,
  options,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
}) {
  const [params] = useSearchParams();
  const submit = useSubmit();
  return (
    <Form method="get" onChange={(e) => submit(e.currentTarget)}>
      {[...params].map(([k, v]) =>
        k === name || k === 'offset' || k === 'before' ? null : (
          <input key={k} type="hidden" name={k} value={v} />
        ),
      )}
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <select id={id} name={name} className={cn(selectClass, 'w-auto')} defaultValue={value}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Form>
  );
}

/**
 * Header of every sales report: location select, extra actions, Export, the tabs, the range chips (with dates for
 * Custom…) and a line saying which days and locations are shown.
 */
export function SalesReportBar({
  tabs = SALES_TABS,
  tab,
  range,
  from,
  to,
  locationId,
  choices,
  shown,
  exportPath,
  report,
  actions,
  note = 'trading days',
  aside,
}: {
  tabs?: readonly { label: string; to: string }[];
  tab: string;
  range: SalesRange;
  from: string;
  to: string;
  locationId: string;
  choices: readonly { id: string; name: string }[];
  /** Locations the report covers. */
  shown: readonly { name: string }[];
  exportPath: string;
  /** Its key among the schedulable reports. */
  report: ReportKey;
  actions?: ReactNode;
  note?: string;
  /** Shown at the end of the range row instead of the days line. */
  aside?: ReactNode;
}) {
  const [params] = useSearchParams();
  const link = useQueryLink();
  const where = shown.length === 1 ? shown[0]!.name : `${shown.length} locations`;
  return (
    <>
      <PageHeader
        actions={
          <>
            {choices.length > 1 ? (
              <QuerySelect
                id="sales-location"
                name="location"
                label="Location"
                value={locationId}
                options={[
                  { value: 'all', label: 'All locations' },
                  ...choices.map((l) => ({ value: l.id, label: l.name })),
                ]}
              />
            ) : null}
            {actions}
            <ExportMenu
              path={exportPath}
              query={params.toString()}
              report={report}
              locationId={locationId}
            />
          </>
        }
      />
      <TabNav label="Report">
        {tabs.map((t) => (
          <Link
            key={t.label}
            to={
              t.to +
              link({
                category: null,
                kind: null,
                method: null,
                staff: null,
                supplier: null,
                offset: null,
              })
            }
            aria-current={t.label === tab ? 'page' : undefined}
            className={cn(tabNavItemClass, t.label === tab && tabNavItemActiveClass)}
          >
            {t.label}
          </Link>
        ))}
      </TabNav>
      <RangeRow range={range} from={from} to={to}>
        {aside ?? (
          <p className="text-body text-muted-foreground">
            {daysLabel(from, to)} · {note} · {where}
          </p>
        )}
      </RangeRow>
    </>
  );
}

/** The range chips, with dates for Custom…, and whatever belongs at the end of their row. */
export function RangeRow({
  ranges = SALES_RANGES,
  range,
  from,
  to,
  children,
}: {
  ranges?: readonly { key: string; label: string }[];
  range: string;
  from: string;
  to: string;
  children?: ReactNode;
}) {
  const [params] = useSearchParams();
  const link = useQueryLink();
  const chip = (active: boolean) =>
    cn(
      'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
      active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Range">
        {ranges.map((r) => (
          <Link
            key={r.key}
            to={link({
              range: r.key,
              offset: null,
              from: r.key === 'custom' ? from : null,
              to: r.key === 'custom' ? to : null,
            })}
            aria-current={range === r.key ? 'true' : undefined}
            className={chip(range === r.key)}
          >
            {r.label}
          </Link>
        ))}
        {range === 'custom' ? (
          <Form method="get" className="flex items-center gap-1">
            {[...params].map(([k, v]) =>
              k === 'from' || k === 'to' || k === 'offset' ? null : (
                <input key={k} type="hidden" name={k} value={v} />
              ),
            )}
            <label className="sr-only" htmlFor="sales-from">
              From
            </label>
            <input
              id="sales-from"
              type="date"
              name="from"
              defaultValue={from}
              className={cn(selectClass, 'w-auto')}
            />
            <label className="sr-only" htmlFor="sales-to">
              To
            </label>
            <input
              id="sales-to"
              type="date"
              name="to"
              defaultValue={to}
              className={cn(selectClass, 'w-auto')}
            />
            <Button type="submit" variant="outline" size="sm">
              Show
            </Button>
          </Form>
        ) : null}
      </div>
      {children}
    </div>
  );
}
