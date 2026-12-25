import {
  costUnitLabel,
  formatQuantity,
  unitCostOf,
  STOCK_BASE_UNITS,
  STOCK_CATEGORIES,
  type StockBaseUnit,
  type StockCategory,
  type StockItem,
} from '@tably/domain';
import {
  Button,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher } from 'react-router';
import {
  Field,
  FormError,
  InventoryTabs,
  PageHeader,
  TextField,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { StockNotice } from '../components/stock-notice';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import type { StockReconciliation } from '@tably/domain';
import { CATEGORY_LABEL, UNIT_LABEL, readQuantity } from '../lib/quantity';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory';

export const meta: Route.MetaFunction = () => [{ title: 'Stock items · Tably HQ' }];

export const handle: PageHandle = { section: 'Inventory', title: 'Stock items' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const { reconciliation } = await apiOrThrow<{ reconciliation: StockReconciliation | null }>(
    context,
    `/locations/${data.locationId}/stock-reconciliation`,
  );
  return { ...data, reconciliation };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  if (form.get('intent') === 'reconcile') {
    const r = await api(context, `/locations/${text(form, 'locationId')}/stock-reconciliations`, {
      method: 'POST',
      body: {},
    });
    return r.ok ? { ok: true } : fail(r.error?.message ?? 'Something went wrong');
  }
  const baseUnit = text(form, 'baseUnit') as StockBaseUnit;
  const par = readQuantity(text(form, 'par'), baseUnit);
  if (par === null)
    return fail(`Reorder level must be an amount in ${UNIT_LABEL[baseUnit]}, like 5 kg`);
  const body: Record<string, unknown> = {
    name: text(form, 'name'),
    sku: text(form, 'sku') || null,
    category: text(form, 'category'),
    baseUnit,
    parMilli: par ?? null,
    area: text(form, 'area') || null,
    isPrepared: form.get('isPrepared') === 'on',
  };
  const unitName = text(form, 'unitName');
  if (unitName) {
    const size = readQuantity(text(form, 'unitSize'), baseUnit);
    if (!size) return fail(`Say how much one "${unitName}" holds, like 25 kg`);
    body.units = [{ name: unitName, factorMilli: size, isDefault: true }];
  }
  const result = await api(context, `/businesses/${text(form, 'businessId')}/stock-items`, {
    method: 'POST',
    body,
  });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

function AddItem({ businessId }: { businessId: string }) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [base, setBase] = useState<StockBaseUnit>('g');
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> New stock item
        </Button>
      </ModalTrigger>
      <ModalContent
        title="New stock item"
        description="Something you buy and count. Stock is kept in grams, millilitres or each; what a supplier sells it in (a case, a bag) is a purchase unit."
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="businessId" value={businessId} />
          <TextField id="item-name" name="name" label="Name" required />
          <div className="grid grid-cols-2 gap-2">
            <Field label="Category" htmlFor="item-category">
              <Select name="category" defaultValue="food">
                <SelectTrigger id="item-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STOCK_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {CATEGORY_LABEL[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Kept in" htmlFor="item-base">
              <Select
                name="baseUnit"
                value={base}
                onValueChange={(v) => setBase(v as StockBaseUnit)}
              >
                <SelectTrigger id="item-base">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STOCK_BASE_UNITS.map((u) => (
                    <SelectItem key={u} value={u}>
                      {UNIT_LABEL[u]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField
              id="item-par"
              name="par"
              label="Reorder level"
              hint="Optional, like 5 kg"
              inputMode="decimal"
            />
            <TextField id="item-sku" name="sku" label="Code" hint="Optional" />
            <TextField
              id="item-area"
              name="area"
              label="Storage area"
              hint="Optional, like Walk-in fridge"
            />
          </div>
          <fieldset className="grid gap-1 rounded-md border p-1.5">
            <legend className="px-0.5 text-sm font-medium">First purchase unit (optional)</legend>
            <div className="grid grid-cols-2 gap-2">
              <TextField id="unit-name" name="unitName" label="Name" hint="Bag 25 kg, Case of 12" />
              <TextField
                id="unit-size"
                name="unitSize"
                label="Holds"
                hint={`In ${UNIT_LABEL[base]}, like 25 kg`}
                inputMode="decimal"
              />
            </div>
          </fieldset>
          <label className="flex items-center gap-1 text-sm">
            <input type="checkbox" name="isPrepared" className="size-2 accent-primary" />
            Made in the kitchen (a sauce or dough other recipes use)
          </label>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Adding…' : 'Add item'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

type Filter = 'all' | StockCategory | 'archived';
/** Once stock is counted here, an item without a level has none left. */
const NONE_LEFT = { qtyMilli: 0, valueMinor: 0 };

export default function Inventory({ loaderData }: Route.ComponentProps) {
  const {
    businessId,
    businessName,
    locationName,
    items,
    suppliers,
    levels,
    counted,
    reconciliation,
  } = loaderData;
  const levelOf = new Map(levels.map((l) => [l.stockItemId, l]));
  const stockValue = levels.reduce((sum, l) => sum + l.valueMinor, 0);
  const canManage = usePermissions().includes('inventory:manage');
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const active = items.filter((i) => i.isActive);
  const count = (f: Filter) =>
    f === 'all'
      ? active.length
      : f === 'archived'
        ? items.length - active.length
        : active.filter((i) => i.category === f).length;
  const shown = items
    .filter((i) => (filter === 'archived' ? !i.isActive : i.isActive))
    .filter((i) => filter === 'all' || filter === 'archived' || i.category === filter)
    .filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()));
  const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));
  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: 'All' },
    ...STOCK_CATEGORIES.map((c) => ({ key: c, label: CATEGORY_LABEL[c] })),
    { key: 'archived', label: 'Archived' },
  ];
  return (
    <>
      <PageHeader
        description={`What ${businessName} buys and counts. On hand and value are for ${locationName}${stockValue > 0 ? `: ${formatMoney(stockValue)} of stock` : ''}.`}
        actions={canManage ? <AddItem businessId={businessId} /> : undefined}
      />
      <StockNotice reconciliation={reconciliation} locationId={loaderData.locationId} quiet />
      <InventoryTabs />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Category" className="flex flex-wrap gap-1">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className="h-4.5 whitespace-nowrap rounded-full border bg-surface px-2 text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary"
            >
              {f.label} <span className="tabular-nums text-muted-foreground">{count(f.key)}</span>
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="Search stock items"
          placeholder="Search stock items"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-4.5 w-32 rounded-md border bg-surface px-1.5 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Stock item</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Bought as</TableHead>
            <TableHead className="text-right">On hand</TableHead>
            <TableHead className="text-right">Average cost</TableHead>
            <TableHead className="text-right">Value</TableHead>
            <TableHead className="text-right">Reorder level</TableHead>
            <TableHead>Suppliers</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={9} className="text-center text-muted-foreground">
                {items.length === 0 ? 'No stock items yet.' : 'Nothing matches.'}
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((i) => (
            <ItemRow
              key={i.id}
              item={i}
              supplierName={supplierName}
              level={levelOf.get(i.id) ?? (counted ? NONE_LEFT : undefined)}
            />
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function ItemRow({
  item: i,
  supplierName,
  level,
}: {
  item: StockItem;
  supplierName: Map<string, string>;
  level: { qtyMilli: number; valueMinor: number } | undefined;
}) {
  const unit = i.units.find((u) => u.isDefault) ?? i.units[0];
  return (
    <TableRow>
      <TableCell className="font-medium">
        <Link to={`/inventory/${i.id}`} className="hover:underline">
          {i.name}
        </Link>
        {i.sku ? <div className="text-xs font-normal text-muted-foreground">{i.sku}</div> : null}
      </TableCell>
      <TableCell>{CATEGORY_LABEL[i.category]}</TableCell>
      <TableCell>
        {unit ? unit.name : <span className="text-muted-foreground">Not bought</span>}
        {i.units.length > 1 ? (
          <span className="text-muted-foreground"> +{i.units.length - 1}</span>
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {level ? (
          <span
            className={
              level.qtyMilli < 0
                ? 'text-danger'
                : i.parMilli !== null && level.qtyMilli < i.parMilli
                  ? 'text-warning'
                  : undefined
            }
          >
            {formatQuantity(level.qtyMilli, i.baseUnit)}
          </span>
        ) : (
          <span className="text-muted-foreground">0</span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {level && unitCostOf(level.qtyMilli, level.valueMinor, i.baseUnit) !== null ? (
          <>
            {formatMoney(unitCostOf(level.qtyMilli, level.valueMinor, i.baseUnit)!)}
            <span className="text-xs text-muted-foreground"> / {costUnitLabel(i.baseUnit)}</span>
          </>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {level ? formatMoney(level.valueMinor) : '—'}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {i.parMilli === null ? '—' : formatQuantity(i.parMilli, i.baseUnit)}
      </TableCell>
      <TableCell className="max-w-24 truncate text-muted-foreground">
        {i.isPrepared
          ? 'Made in house'
          : i.supplierIds.map((id) => supplierName.get(id) ?? '').join(', ') || '—'}
      </TableCell>
      <TableCell>
        {i.isActive ? (
          <StatusPill tone="success">Active</StatusPill>
        ) : (
          <StatusPill>Archived</StatusPill>
        )}
      </TableCell>
    </TableRow>
  );
}
