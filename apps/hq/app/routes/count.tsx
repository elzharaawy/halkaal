import {
  costUnitLabel,
  formatQuantity,
  INVENTORY_ACCOUNT,
  STOCK_CATEGORIES,
  unitCostOf,
  valueAtUnitCost,
  type Approvers,
  type StockCount,
  type StockItem,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft, Check, Info } from 'lucide-react';
import { useState } from 'react';
import { Link, redirect, useFetcher } from 'react-router';
import { RegularCount } from '../components/regular-count';
import {
  FormError,
  InventoryTabs,
  PageHeader,
  fail,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney, parseMajor, toMajor } from '../lib/money';
import { COUNT_UNIT, readQuantity } from '../lib/quantity';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/count';

export const meta: Route.MetaFunction = () => [{ title: 'Stock count · Tably HQ' }];

export const handle: PageHandle = {
  section: 'Inventory',
  title: 'Stock count',
  titleFrom: (data) => {
    const count = (data as { count?: StockCount } | undefined)?.count;
    return count?.kind === 'first' ? 'Opening stock' : count?.closingDay ? 'Daily closing' : null;
  },
};

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const count = await apiOrThrow<StockCount>(context, `/stock-counts/${params.id}`);
  const approvers =
    count.kind === 'regular' && count.status === 'counted'
      ? (await apiOrThrow<Approvers>(context, `/stock-counts/${params.id}/approvers`)).approvers
      : [];
  return { ...data, count, approvers };
}

interface Row {
  id: string;
  qty: string;
  cost: string;
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({
  request,
  context,
  params,
}: Route.ActionArgs): Promise<ActionResult | Response> {
  const form = await request.formData();
  const kind = text(form, 'kind');
  const approvalOf = () =>
    text(form, 'approver')
      ? { membershipId: text(form, 'approver'), pin: text(form, 'pin') }
      : undefined;
  if (kind === 'recount') {
    const done = await api(context, `/stock-counts/${params.id}/recount`, {
      method: 'POST',
      body: { stockItemIds: JSON.parse(text(form, 'ids') || '[]'), approval: approvalOf() },
    });
    return done.ok
      ? { ok: true, message: 'Count those items again' }
      : fail(done.error?.message ?? 'Could not reopen the count');
  }
  if (kind === 'cancel') {
    const gone = await api(context, `/stock-counts/${params.id}/cancel`, { method: 'POST' });
    return gone.ok
      ? redirect(text(form, 'back') || '/inventory/counts')
      : fail(gone.error?.message ?? 'Could not cancel the count');
  }
  if (kind === 'post-regular') {
    const done = await api(context, `/stock-counts/${params.id}/post`, {
      method: 'POST',
      body: {
        approval: approvalOf(),
        ...(text(form, 'salesMayBeMissing') === 'true' ? { salesMayBeMissing: true } : {}),
      },
    });
    return done.ok
      ? { ok: true, message: 'Count posted' }
      : fail(done.error?.message ?? 'Could not post the count');
  }
  const rows = JSON.parse(text(form, 'rows') || '[]') as Row[];
  const { items } = await apiOrThrow<{ items: StockItem[] }>(
    context,
    `/businesses/${text(form, 'businessId')}/stock-items`,
  );
  const byId = new Map(items.map((i) => [i.id, i]));
  const lines: { stockItemId: string; countedMilli: number; valueMinor: number | null }[] = [];
  for (const r of rows) {
    if (r.qty.trim() === '') continue; // not counted yet
    const item = byId.get(r.id);
    if (!item) continue;
    const qty = readQuantity(r.qty, item.baseUnit, COUNT_UNIT[item.baseUnit]);
    if (qty === null || qty === undefined)
      return fail(`"${r.qty}" is not an amount for ${item.name}, like 1.8 kg`);
    let value: number | null = null;
    if (r.cost.trim() !== '') {
      const cost = parseMajor(r.cost);
      if (cost === null) return fail(`"${r.cost}" is not a cost for ${item.name}, like 18.40`);
      value = valueAtUnitCost(qty, cost, item.baseUnit);
    } else if (qty === 0) value = 0;
    lines.push({ stockItemId: item.id, countedMilli: qty, valueMinor: value });
  }
  if (lines.length > 0) {
    const saved = await api(context, `/stock-counts/${params.id}/lines`, {
      method: 'PUT',
      body: { lines },
    });
    if (!saved.ok) return fail(saved.error?.message ?? 'Could not save the count');
  }
  if (kind === 'submit') {
    const done = await api(context, `/stock-counts/${params.id}/submit`, {
      method: 'POST',
      body: { blankAsZero: text(form, 'blankAsZero') === 'true' },
    });
    return done.ok
      ? { ok: true, message: 'Count submitted' }
      : fail(done.error?.message ?? 'Could not submit the count');
  }
  if (kind === 'save' && text(form, 'regular') === 'true')
    return redirect(text(form, 'back') || '/inventory/counts');
  if (kind === 'post') {
    const posted = await api(context, `/stock-counts/${params.id}/post`, { method: 'POST' });
    if (!posted.ok) return fail(posted.error?.message ?? 'Could not post the count');
    return { ok: true, message: 'Opening stock posted' };
  }
  return { ok: true, message: 'Draft saved' };
}

/** 'all', 'todo' (not counted), 'none' (no storage area) or the name of an area. */
type Filter = string;
const NO_AREA = '\u0000none';

export default function CountPage({ loaderData }: Route.ComponentProps) {
  const { count, items, locationName, approvers, businessId } = loaderData;
  if (count.kind === 'regular')
    return (
      <RegularCount
        businessId={businessId}
        count={count}
        items={items}
        locationName={locationName}
        approvers={approvers}
      />
    );
  return <FirstCount loaderData={loaderData} />;
}

function FirstCount({ loaderData }: { loaderData: Route.ComponentProps['loaderData'] }) {
  const { count, items, suppliers, levels, locationName, businessId } = loaderData;
  const perms = usePermissions();
  const posted = count.status === 'posted';
  const active = items.filter((i) => i.isActive);
  const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));
  const lineOf = new Map(count.lines.map((l) => [l.stockItemId, l]));

  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(
      active.map((i) => {
        const l = lineOf.get(i.id);
        const cost =
          l && l.valueMinor !== null && l.countedMilli > 0
            ? unitCostOf(l.countedMilli, l.valueMinor, i.baseUnit)
            : null;
        return [
          i.id,
          {
            id: i.id,
            qty: l ? formatQuantity(l.countedMilli, i.baseUnit).replace(/ each$/, '') : '',
            cost: cost === null ? '' : toMajor(cost),
          },
        ];
      }),
    ),
  );
  const [filter, setFilter] = useState<Filter>('all');
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';

  const read = (i: StockItem) => {
    const r = rows[i.id]!;
    const qty =
      r.qty.trim() === '' ? undefined : readQuantity(r.qty, i.baseUnit, COUNT_UNIT[i.baseUnit]);
    const cost = r.cost.trim() === '' ? undefined : parseMajor(r.cost);
    const value =
      qty === undefined || qty === null
        ? null
        : qty === 0
          ? 0
          : cost === undefined || cost === null
            ? null
            : valueAtUnitCost(qty, cost, i.baseUnit);
    return { qty, cost, value, counted: qty !== undefined && qty !== null };
  };
  const states = active.map((i) => ({ item: i, ...read(i) }));
  const counted = states.filter((s) => s.counted).length;
  const complete = states.filter((s) => s.counted && s.value !== null).length;
  const total = states.reduce((sum, s) => sum + (s.value ?? 0), 0);
  // What posting changes: the counted value less what deliveries already put on the books.
  const booked = new Map(levels.map((l) => [l.stockItemId, l.valueMinor]));
  const changes = STOCK_CATEGORIES.map((c) => ({
    category: c,
    change: states
      .filter((s) => s.item.category === c && s.value !== null)
      .reduce((sum, s) => sum + s.value! - (booked.get(s.item.id) ?? 0), 0),
  })).filter((c) => c.change !== 0);
  const readyToPost = complete === active.length && active.length > 0;
  // Areas in name order, "No area" last; an area is done when all its items are counted.
  const areas = [...new Set(active.map((i) => i.area).filter((a): a is string => a !== null))]
    .sort((a, b) => a.localeCompare(b))
    .map((a) => ({ key: a, label: a, name: a }))
    .concat(
      active.some((i) => i.area === null)
        ? [{ key: NO_AREA, label: 'No area', name: 'No area' }]
        : [],
    )
    .map((a) => {
      const mine = states.filter((s) => (s.item.area ?? NO_AREA) === a.key);
      return { ...a, items: mine.length, done: mine.every((s) => s.counted) };
    });

  const shown = states.filter((s) =>
    filter === 'all' ? true : filter === 'todo' ? !s.counted : (s.item.area ?? NO_AREA) === filter,
  );
  const submit = (kind: 'save' | 'post') =>
    fetcher.submit(
      { kind, businessId, rows: JSON.stringify(Object.values(rows)) },
      { method: 'post' },
    );
  const set = (id: string, patch: Partial<Row>) =>
    setRows((r) => ({ ...r, [id]: { ...r[id]!, ...patch } }));
  const chips: { key: Filter; label: string; n: number }[] = [
    { key: 'all', label: 'All', n: active.length },
    { key: 'todo', label: 'Not counted', n: active.length - counted },
    ...areas.map((a) => ({
      key: a.key,
      label: a.label,
      n: a.items,
    })),
  ];

  return (
    <>
      <PageHeader
        description={`First count at ${locationName}`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/inventory/counts">
                <ArrowLeft aria-hidden /> Counts
              </Link>
            </Button>
            {!posted && perms.includes('inventory:count') ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => submit('save')}>
                  Save draft
                </Button>
                <Button
                  disabled={busy || !readyToPost || !perms.includes('inventory:manage')}
                  onClick={() => submit('post')}
                >
                  <Check aria-hidden /> Post opening stock
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <InventoryTabs />
      {posted ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-success-soft p-2 text-body">
          <Check className="mt-0.25 size-2 shrink-0 text-success" aria-hidden />
          <p>
            <strong>Posted</strong> on {count.entryDate} by {count.postedByName}:{' '}
            {formatMoney(count.totalValueMinor)} of opening stock is in the books. Stock here is
            what was counted.
          </p>
        </div>
      ) : (
        <div className="flex items-start gap-1.5 rounded-lg bg-info-soft p-2 text-body">
          <Info className="mt-0.25 size-2 shrink-0 text-info" aria-hidden />
          <p>
            <strong>Go-live count.</strong> Count every item and give what it cost per unit. Posting
            sets the stock to exactly what you counted, whatever was there before, and books the
            difference (more: opening balance equity, less: cost of sales). Count again anything
            delivered since you counted it. It can be done once per location; after that, use
            regular counts.
            {!perms.includes('inventory:manage')
              ? ' Posting needs someone who manages inventory.'
              : ''}
          </p>
        </div>
      )}
      <div className="grid gap-0.5">
        <div className="flex items-center justify-between text-body">
          <span className="font-medium">
            {counted} of {active.length} items counted
          </span>
          {areas.length > 1 ? (
            <span className="text-muted-foreground">
              {areas.some((a) => a.done)
                ? `${areas
                    .filter((a) => a.done)
                    .map((a) => a.name)
                    .join(', ')} done`
                : ''}
              {areas.some((a) => a.done) && areas.some((a) => !a.done) ? ' · ' : ''}
              {areas.some((a) => !a.done)
                ? `${areas
                    .filter((a) => !a.done)
                    .map((a) => a.name)
                    .join(', ')} to go`
                : ''}
            </span>
          ) : null}
          {complete < counted ? (
            <span className="text-warning">{counted - complete} still need a cost</span>
          ) : null}
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div
            className="h-full bg-primary"
            style={{ width: `${active.length === 0 ? 0 : (100 * counted) / active.length}%` }}
          />
        </div>
      </div>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={filter === c.key}
            onClick={() => setFilter(c.key)}
            className="h-4.5 whitespace-nowrap rounded-full border bg-surface px-2 text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
          >
            {c.label} <span className="tabular-nums text-muted-foreground">{c.n}</span>
          </button>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Stock item</TableHead>
            <TableHead>Area</TableHead>
            <TableHead className="text-right">Counted</TableHead>
            <TableHead className="text-right">Cost per unit</TableHead>
            <TableHead className="text-right">Value</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map(({ item, value, counted: isCounted, qty, cost }) => {
            const r = rows[item.id]!;
            const badQty = r.qty.trim() !== '' && (qty === null || qty === undefined);
            const badCost = r.cost.trim() !== '' && (cost === null || cost === undefined);
            return (
              <TableRow key={item.id}>
                <TableCell className="font-medium">
                  {item.name}
                  <div className="text-xs font-normal text-muted-foreground">
                    {item.isPrepared
                      ? 'Made in house'
                      : (item.supplierIds.map((id) => supplierName.get(id)).find(Boolean) ?? '')}
                  </div>
                </TableCell>
                <TableCell>{item.area ?? '—'}</TableCell>
                <TableCell className="text-right">
                  <input
                    aria-label={`Counted ${item.name}`}
                    value={r.qty}
                    onChange={(e) => set(item.id, { qty: e.target.value })}
                    placeholder={
                      item.baseUnit === 'each' ? 'each' : item.baseUnit === 'g' ? 'kg' : 'L'
                    }
                    inputMode="decimal"
                    readOnly={posted}
                    aria-invalid={badQty || undefined}
                    className="h-4.5 w-12 rounded-md border bg-surface px-1.5 text-right tabular-nums read-only:bg-muted aria-invalid:border-danger"
                  />
                </TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex items-center gap-0.5">
                    <span className="text-muted-foreground">$</span>
                    <input
                      aria-label={`Cost per ${costUnitLabel(item.baseUnit)} of ${item.name}`}
                      value={r.cost}
                      onChange={(e) => set(item.id, { cost: e.target.value })}
                      inputMode="decimal"
                      readOnly={posted}
                      aria-invalid={badCost || undefined}
                      className="h-4.5 w-10 rounded-md border bg-surface px-1.5 text-right tabular-nums read-only:bg-muted aria-invalid:border-danger"
                    />
                    <span className="w-5 text-left text-xs text-muted-foreground">
                      / {costUnitLabel(item.baseUnit)}
                    </span>
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {value !== null ? (
                    formatMoney(value)
                  ) : isCounted ? (
                    <StatusPill tone="warning">Needs cost</StatusPill>
                  ) : (
                    '—'
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      {fetcher.data?.ok && fetcher.data.message && !busy ? (
        <p role="status" className="text-body text-success">
          {fetcher.data.message}
        </p>
      ) : null}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-2 pt-2.5">
          <div>
            <div className="text-body text-muted-foreground">Opening stock so far</div>
            <div className="text-display font-semibold tabular-nums">{formatMoney(total)}</div>
          </div>
          <p className="max-w-40 text-body text-muted-foreground">
            On posting:{' '}
            {changes.length
              ? `${changes
                  .map(
                    (c) =>
                      `${INVENTORY_ACCOUNT[c.category]} Inventory - ${c.category} ${c.change > 0 ? '+' : '−'}${formatMoney(Math.abs(c.change))}`,
                  )
                  .join(', ')}.`
              : 'nothing changes in the books yet.'}
          </p>
        </CardContent>
      </Card>
    </>
  );
}
