import { Button, cn, TabNav, tabNavItemActiveClass, tabNavItemClass } from '@tably/ui';
import { Download } from 'lucide-react';
import type { ReactNode } from 'react';
import { Form, Link, useSearchParams, useSubmit } from 'react-router';
import { daysLabel, SALES_RANGES, type SalesRange } from '../lib/sales-report';
import { PageHeader } from './bits';
import { selectClass } from './po-form';

/** The tabs of the sales reports (designs `sales-summary`, `sales-by-item`, `sales-by-staff`). */
const SALES_TABS = [
  { label: 'Summary', to: '/reports/sales' },
  { label: 'By item', to: '/reports/sales/items' },
  { label: 'By staff', to: '/reports/sales/staff' },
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
        k === name ? null : <input key={k} type="hidden" name={k} value={v} />,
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
 * Header of every sales report: location select, extra actions, Export CSV, the tabs, the range chips (with dates for
 * Custom…) and a line saying which days and locations are shown.
 */
export function SalesReportBar({
  tab,
  range,
  from,
  to,
  locationId,
  choices,
  shown,
  exportPath,
  actions,
  note = 'trading days',
}: {
  tab: (typeof SALES_TABS)[number]['label'];
  range: SalesRange;
  from: string;
  to: string;
  locationId: string;
  choices: readonly { id: string; name: string }[];
  /** Locations the report covers. */
  shown: readonly { name: string }[];
  exportPath: string;
  actions?: ReactNode;
  note?: string;
}) {
  const [params] = useSearchParams();
  const link = useQueryLink();
  const chip = (active: boolean) =>
    cn(
      'flex h-4.5 items-center rounded-full border px-2 text-body transition-colors',
      active ? 'border-primary bg-primary-soft text-primary' : 'bg-surface hover:bg-muted',
    );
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
            <Button asChild>
              <a href={`${exportPath}?${params.toString()}`} download>
                <Download aria-hidden /> Export CSV
              </a>
            </Button>
          </>
        }
      />
      <TabNav label="Sales report">
        {SALES_TABS.map((t) => (
          <Link
            key={t.label}
            to={t.to + link({ category: null })}
            aria-current={t.label === tab ? 'page' : undefined}
            className={cn(tabNavItemClass, t.label === tab && tabNavItemActiveClass)}
          >
            {t.label}
          </Link>
        ))}
      </TabNav>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Range">
          {SALES_RANGES.map((r) => (
            <Link
              key={r.key}
              to={link({
                range: r.key,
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
                k === 'from' || k === 'to' ? null : (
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
        <p className="text-body text-muted-foreground">
          {daysLabel(from, to)} · {note} · {where}
        </p>
      </div>
    </>
  );
}
