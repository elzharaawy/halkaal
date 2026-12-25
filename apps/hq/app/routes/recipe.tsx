import {
  FOOD_COST_TARGET_PPM,
  foodCostPpm,
  formatQuantity,
  milliToDecimal,
  RECIPE_TARGETS,
  type RecipeDetail,
  type RecipeTargetKind,
  type StockItem,
} from '@tably/domain';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft, Info, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useFetcher } from 'react-router';
import { FormError, PageHeader, fail, usePermissions, type ActionResult } from '../components/bits';
import { selectClass } from '../components/po-form';
import { useClock } from '../components/location-clock';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { readQuantity, UNIT_LABEL } from '../lib/quantity';
import { lineCostMinor, readWaste, recipePath, shareText, wasteText } from '../lib/recipes';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/recipe';

export const meta: Route.MetaFunction = () => [{ title: 'Recipe · Tably HQ' }];

export const handle: PageHandle = { section: 'Menus', title: 'Recipe' };

const kindOf = (k: string | undefined): RecipeTargetKind => {
  const kind = RECIPE_TARGETS.find((t) => t === k);
  if (!kind) throw new Response('Not found', { status: 404 });
  return kind;
};

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const kind = kindOf(params.kind);
  const data = await loadInventoryContext(request, context);
  const detail = await apiOrThrow<RecipeDetail>(
    context,
    `/businesses/${data.businessId}/recipes/${kind}/${params.id}?locationId=${data.locationId}`,
  );
  return {
    detail,
    items: data.items,
    businessId: data.businessId,
    locationName: data.locationName,
  };
}

interface RowInput {
  stockItemId: string;
  qty: string;
  waste: string;
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({
  request,
  context,
  params,
}: Route.ActionArgs): Promise<ActionResult> {
  const kind = kindOf(params.kind);
  const form = await request.formData();
  const businessId = text(form, 'businessId');
  let rows: RowInput[];
  try {
    rows = JSON.parse(text(form, 'lines') || '[]') as RowInput[];
  } catch {
    return fail('The recipe could not be read; reload the page');
  }
  const catalogue = await apiOrThrow<{ items: StockItem[] }>(
    context,
    `/businesses/${businessId}/stock-items`,
  );
  const byId = new Map(catalogue.items.map((i) => [i.id, i]));
  const lines = [];
  for (const r of rows) {
    const item = byId.get(r.stockItemId);
    if (!item) return fail('Choose a stock item for every line');
    const qty = readQuantity(r.qty, item.baseUnit);
    if (!qty) return fail(`Say how much ${item.name} one portion uses, like 125 g`);
    const waste = readWaste(r.waste);
    if (waste === null) return fail(`Waste for ${item.name} must be a percent from 0 to 90`);
    lines.push({ stockItemId: item.id, qtyMilli: qty, wastePpm: waste });
  }
  let yieldMilli: number;
  if (kind === 'stock_item') {
    const own = byId.get(params.id);
    const made = own ? readQuantity(text(form, 'yield'), own.baseUnit) : null;
    if (!made || !own)
      return fail(`Say how much one batch makes${own ? `, in ${UNIT_LABEL[own.baseUnit]}` : ''}`);
    yieldMilli = made;
  } else {
    const portions = Number(text(form, 'yield') || '1');
    if (!Number.isInteger(portions) || portions < 1 || portions > 1000)
      return fail('Portions must be a whole number from 1 to 1000');
    yieldMilli = portions * 1_000;
  }
  const res = await api(context, `/businesses/${businessId}/recipes`, {
    method: 'POST',
    body: { target: { kind, id: params.id }, yieldMilli, lines },
  });
  return res.ok ? { ok: true } : fail(res.error?.message ?? 'Something went wrong');
}

export default function RecipePage({ loaderData }: Route.ComponentProps) {
  const clock = useClock();
  const { detail, items, businessId, locationName } = loaderData;
  const { target, current } = detail;
  const canManage = usePermissions().includes('inventory:manage');
  const fetcher = useFetcher<typeof action>();
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const costs = useMemo(
    () => new Map(detail.unitCosts.map((c) => [c.stockItemId, c])),
    [detail.unitCosts],
  );
  const own = target.kind === 'stock_item' ? byId.get(target.id) : undefined;

  const initialRows = (): RowInput[] =>
    (current?.lines ?? []).map((l) => ({
      stockItemId: l.stockItemId,
      qty: milliToDecimal(l.qtyMilli),
      waste: wasteText(l.wastePpm),
    }));
  const initialYield = () =>
    target.kind === 'stock_item'
      ? current
        ? milliToDecimal(current.yieldMilli)
        : ''
      : String(Math.max(1, Math.round((current?.yieldMilli ?? 1_000) / 1_000)));

  const [rows, setRows] = useState<RowInput[]>(initialRows);
  const [yieldText, setYieldText] = useState(initialYield);
  const [adding, setAdding] = useState<'raw' | 'prepared' | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  // after a save the loader brings the new version: start from it
  const [seenVersion, setSeenVersion] = useState(current?.id);
  if (current?.id !== seenVersion) {
    setSeenVersion(current?.id);
    setRows(initialRows());
    setYieldText(initialYield());
  }

  // live costs while editing (display only; the saved figure comes from the server)
  const portions =
    target.kind === 'stock_item' ? 1 : Math.max(1, Math.round(Number(yieldText) || 1));
  const lineCosts = rows.map((r) => {
    const item = byId.get(r.stockItemId);
    if (!item) return null;
    const qty = readQuantity(r.qty, item.baseUnit);
    const waste = readWaste(r.waste);
    if (!qty || waste === null) return null;
    return lineCostMinor(qty, waste, costs.get(item.id), 1 / portions);
  });
  const total = lineCosts.reduce<number>((s, c) => s + (c ?? 0), 0);
  const unknown = rows.length > 0 && lineCosts.some((c) => c === null);
  const price = target.priceMinor ?? 0;
  const share = target.kind === 'menu_item' ? foodCostPpm(total, price) : null;
  const dirty =
    JSON.stringify(rows) !== JSON.stringify(initialRows()) || yieldText !== initialYield();

  const update = (i: number, patch: Partial<RowInput>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const used = new Set(rows.map((r) => r.stockItemId));
  const choices = items.filter(
    (i) =>
      i.isActive &&
      !used.has(i.id) &&
      i.id !== target.id &&
      (adding === 'prepared' ? i.isPrepared : !i.isPrepared),
  );

  const back =
    target.kind === 'stock_item' ? (
      <Link to={`/inventory/${target.id}`}>
        <ArrowLeft aria-hidden /> {target.name}
      </Link>
    ) : (
      <Link to="/menu">
        <ArrowLeft aria-hidden /> Menu
      </Link>
    );

  const breakdown = rows
    .map((r, i) => ({ name: byId.get(r.stockItemId)?.name ?? '?', cost: lineCosts[i] ?? 0 }))
    .filter((b) => b.cost > 0)
    .sort((a, b) => b.cost - a.cost);

  return (
    <fetcher.Form method="post" className="grid gap-3">
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="lines" value={JSON.stringify(rows)} />
      <PageHeader
        description={`${target.context} · ${target.name}`}
        actions={
          <>
            <Button asChild variant="outline">
              {back}
            </Button>
            <Button
              type="button"
              variant="outline"
              aria-pressed={showHistory}
              onClick={() => setShowHistory((s) => !s)}
            >
              History
            </Button>
            {canManage ? (
              <Button type="submit" disabled={fetcher.state !== 'idle' || !dirty}>
                {fetcher.state !== 'idle' ? 'Saving…' : 'Save new version'}
              </Button>
            ) : null}
          </>
        }
      />
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />

      {target.kind === 'stock_item' ? (
        <div className="grid gap-2 sm:grid-cols-3">
          <StatTile
            label="Cost per batch"
            value={rows.length ? formatMoney(total) : '—'}
            detail={unknown ? 'Some ingredients have no cost yet' : `At ${locationName}'s costs`}
          />
          <StatTile
            label="One batch makes"
            value={own && yieldText ? `${yieldText} ${own.baseUnit}` : '—'}
          />
          <StatTile
            label={`Cost per ${own?.baseUnit === 'each' ? 'each' : own?.baseUnit === 'ml' ? 'L' : 'kg'}`}
            value={(() => {
              const made = own ? readQuantity(yieldText, own.baseUnit) : null;
              if (!own || !made || !rows.length) return '—';
              const per = own.baseUnit === 'each' ? 1_000 : 1_000_000;
              return formatMoney(Math.round((total * per) / made));
            })()}
          />
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label="Cost per portion"
            value={rows.length ? formatMoney(total) : '—'}
            detail={unknown ? 'Some ingredients have no cost yet' : 'At current average costs'}
          />
          <StatTile
            label={target.kind === 'menu_item' ? 'Menu price' : 'Adds to the price'}
            value={formatMoney(price)}
            detail="Before sales tax"
          />
          <StatTile
            label="Food cost"
            value={share === null || !rows.length || unknown ? '—' : shareText(share)}
            detail={`Target ${shareText(FOOD_COST_TARGET_PPM).replace('.0', '')} or less`}
            className={
              !unknown && share !== null && share > FOOD_COST_TARGET_PPM ? 'border-warning' : ''
            }
          />
          <StatTile
            label="Margin"
            value={rows.length && !unknown ? formatMoney(price - total) : '—'}
            detail={unknown ? 'Known once every ingredient has a cost' : 'Per portion'}
          />
        </div>
      )}

      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-1">
            <CardTitle>
              {target.kind === 'stock_item' ? 'One batch uses' : 'One portion uses'}
            </CardTitle>
            <span className="text-body text-muted-foreground">
              {current
                ? `Valid from ${clock.date(current.validFrom)} · for every location`
                : 'No recipe yet'}
            </span>
          </CardHeader>
          <CardContent className="grid gap-2 px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-3">Ingredient</TableHead>
                  <TableHead className="w-16 text-right">Quantity</TableHead>
                  <TableHead className="w-12 text-right">Waste %</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="w-6">
                    <span className="sr-only">Remove</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground">
                      Nothing yet: add the stock items one{' '}
                      {target.kind === 'stock_item' ? 'batch' : 'portion'} uses.
                    </TableCell>
                  </TableRow>
                ) : null}
                {rows.map((r, i) => {
                  const item = byId.get(r.stockItemId);
                  return (
                    <TableRow key={r.stockItemId}>
                      <TableCell className="pl-3">
                        <div className="font-medium">
                          {item?.isPrepared ? (
                            <Link
                              to={recipePath('stock_item', r.stockItemId)}
                              className="hover:underline"
                            >
                              {item.name}
                            </Link>
                          ) : (
                            (item?.name ?? 'Unknown item')
                          )}
                        </div>
                        <div className="text-caption text-muted-foreground">
                          {item?.isPrepared ? 'Prepared item' : 'Stock item'}
                          {item && !item.isActive ? ' · archived' : ''}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-0.5">
                          <input
                            aria-label={`Quantity of ${item?.name ?? 'item'}`}
                            className={`${selectClass} w-10 text-right`}
                            value={r.qty}
                            disabled={!canManage}
                            inputMode="decimal"
                            onChange={(e) => update(i, { qty: e.target.value })}
                          />
                          <span className="w-3 text-left text-caption text-muted-foreground">
                            {item?.baseUnit === 'each' ? 'each' : item?.baseUnit}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <input
                          aria-label={`Waste for ${item?.name ?? 'item'}`}
                          className={`${selectClass} w-7 text-right`}
                          value={r.waste}
                          disabled={!canManage}
                          inputMode="decimal"
                          onChange={(e) => update(i, { waste: e.target.value })}
                        />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {lineCosts[i] === null ? '—' : formatMoney(lineCosts[i] ?? 0)}
                      </TableCell>
                      <TableCell>
                        {canManage ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove ${item?.name ?? 'line'}`}
                            onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
                <TableRow>
                  <TableCell className="pl-3">
                    <div className="font-medium">Cooking and prep overhead</div>
                    <div className="text-caption text-muted-foreground">Not tracked: leave out</div>
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground">—</TableCell>
                  <TableCell className="text-right text-muted-foreground">—</TableCell>
                  <TableCell className="text-right text-muted-foreground">—</TableCell>
                  <TableCell />
                </TableRow>
              </TableBody>
            </Table>
            <div className="grid gap-1.5 px-3">
              <div className="flex flex-wrap items-end gap-1">
                <label className="grid gap-0.5 text-sm font-medium">
                  {target.kind === 'stock_item'
                    ? `One batch makes (${own ? UNIT_LABEL[own.baseUnit] : ''})`
                    : 'Portions it makes'}
                  <input
                    name="yield"
                    className={`${selectClass} w-14`}
                    value={yieldText}
                    disabled={!canManage}
                    inputMode="decimal"
                    onChange={(e) => setYieldText(e.target.value)}
                  />
                </label>
              </div>
              {canManage && adding ? (
                <div className="flex flex-wrap items-center gap-1">
                  <select
                    aria-label={adding === 'prepared' ? 'Prepared item' : 'Stock item'}
                    className={`${selectClass} max-w-[320px]`}
                    defaultValue=""
                    onChange={(e) => {
                      const id = e.target.value;
                      if (!id) return;
                      setRows((rs) => [...rs, { stockItemId: id, qty: '', waste: '0' }]);
                      setAdding(null);
                    }}
                  >
                    <option value="">
                      {choices.length ? 'Choose an item…' : 'Nothing left to add'}
                    </option>
                    {choices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <Button type="button" variant="ghost" onClick={() => setAdding(null)}>
                    Cancel
                  </Button>
                </div>
              ) : null}
              {canManage ? (
                <div className="flex flex-wrap gap-1">
                  <Button type="button" variant="outline" onClick={() => setAdding('raw')}>
                    <Plus aria-hidden /> Add ingredient
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setAdding('prepared')}>
                    <Plus aria-hidden /> Add prepared item
                  </Button>
                </div>
              ) : null}
            </div>
          </CardContent>
        </Card>

        <div className="grid gap-3">
          {target.kind === 'menu_item' ? (
            <Card>
              <CardHeader>
                <CardTitle>Modifiers add to it</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-1.5">
                {detail.modifiers.length === 0 ? (
                  <p className="text-muted-foreground">This item has no modifier options.</p>
                ) : null}
                {detail.modifiers.map((m) => {
                  const first = m.current?.lines[0];
                  const firstItem = first ? byId.get(first.stockItemId) : undefined;
                  return (
                    <Link
                      key={m.optionId}
                      to={recipePath('modifier_option', m.optionId)}
                      className="flex items-center justify-between gap-2 border-b pb-1.5 last:border-0 hover:text-primary"
                    >
                      <span>
                        <span className="block font-medium">{m.name}</span>
                        <span className="block text-caption text-muted-foreground">
                          {m.groupName}
                        </span>
                      </span>
                      <span className="text-right text-body text-muted-foreground tabular-nums">
                        {!m.current
                          ? 'No recipe'
                          : `${
                              firstItem && first
                                ? m.current.lines.length > 1
                                  ? `${m.current.lines.length} items`
                                  : `+${formatQuantity(first.qtyMilli, firstItem.baseUnit)}`
                                : 'Nothing'
                            }${m.cost ? ` · ${formatMoney(m.cost.costMinor)}` : ''}`}
                      </span>
                    </Link>
                  );
                })}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Where the cost goes</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1.5">
              {breakdown.length === 0 ? (
                <p className="text-muted-foreground">No costed ingredients yet.</p>
              ) : null}
              {breakdown.map((b) => {
                const pct = total > 0 ? Math.round((b.cost / total) * 100) : 0;
                return (
                  <div key={b.name} className="grid gap-0.5">
                    <div className="flex justify-between text-body">
                      <span>{b.name}</span>
                      <span className="tabular-nums text-muted-foreground">{pct}%</span>
                    </div>
                    <div className="h-1 rounded-sm bg-muted">
                      <div className="h-1 rounded-sm bg-primary" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <div className="flex gap-1.5 rounded-lg bg-info-soft p-2 text-body text-foreground">
            <Info className="mt-0.25 size-2 shrink-0 text-info" aria-hidden />
            <p>
              A change is saved as a new version from the moment you save it. Sales before then keep
              the old recipe.
            </p>
          </div>

          {showHistory ? (
            <Card>
              <CardHeader>
                <CardTitle>History</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-1">
                {detail.versions.length === 0 ? (
                  <p className="text-muted-foreground">No versions yet.</p>
                ) : null}
                {detail.versions.map((v) => (
                  <div key={v.id} className="flex items-center justify-between gap-1 text-body">
                    <span>
                      From {clock.date(v.validFrom)}
                      <span className="text-muted-foreground">
                        {' '}
                        · {v.lines.length} ingredient{v.lines.length === 1 ? '' : 's'}
                        {v.createdByName ? ` · ${v.createdByName}` : ''}
                      </span>
                    </span>
                    {v.id === current?.id ? <StatusPill tone="success">Current</StatusPill> : null}
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </fetcher.Form>
  );
}
