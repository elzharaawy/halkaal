import {
  costUnitLabel,
  formatQuantity,
  isOverMaximum,
  newId,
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
  cn,
} from '@tably/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useFetcher, useSearchParams } from 'react-router';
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
import {
  AccountField,
  CategoryField,
  InventoryAccountField,
  NameListField,
  namesInUse,
  ReorderAndMaximum,
  TypeField,
} from '../components/stock-fields';
import { selectClass } from '../components/po-form';
import { StockNotice } from '../components/stock-notice';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import type { StockReconciliation } from '@tably/domain';
import { CATEGORY_LABEL, UNIT_LABEL, readQuantity } from '../lib/quantity';
import { readItemFields, readOpening } from '../lib/stock-form';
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
  const fields = readItemFields(form, baseUnit);
  if (!fields.ok) return fail(fields.error);
  const opening = readOpening(form, baseUnit);
  if (!opening.ok) return fail(opening.error);
  const body: Record<string, unknown> = {
    id: text(form, 'id'),
    ...fields.value,
    baseUnit,
    opening: opening.value,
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

function AddItem(props: ItemFormProps) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> New stock item
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Add new stock item"
        description="Something you buy and count, linked to its inventory account."
      >
        <ItemForm {...props} fetcher={fetcher} />
      </ModalContent>
    </Modal>
  );
}

interface ItemFormProps {
  businessId: string;
  locationId: string;
  /** Where stock can be: the business's venues. */
  venues: { id: string; name: string }[];
  categories: { id: string; name: string; isActive: boolean }[];
  areas: string[];
}

function ItemForm({
  businessId,
  locationId,
  venues,
  categories,
  areas,
  fetcher,
}: ItemFormProps & { fetcher: ReturnType<typeof useFetcher<typeof action>> }) {
  // One id per opened form: sent twice, it is still one item with its opening stock posted once.
  const [id] = useState(() => newId());
  const [base, setBase] = useState<StockBaseUnit>('g');
  const [type, setType] = useState<StockCategory>('food');
  const perms = usePermissions();
  const canOpen = perms.includes('inventory:count') && venues.length > 0;
  const unit = costUnitLabel(base);
  return (
    <fetcher.Form method="post" className="grid gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="businessId" value={businessId} />
      <TextField
        id="item-name"
        name="name"
        label="Item name"
        placeholder="e.g. Tomatoes"
        required
      />
      <div className="grid grid-cols-2 gap-2">
        <TextField id="item-sku" name="sku" label="SKU" placeholder="e.g. TOM-001" />
        <Field label="Unit of measure" htmlFor="item-base">
          <Select name="baseUnit" value={base} onValueChange={(v) => setBase(v as StockBaseUnit)}>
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
      </div>
      <TypeField
        id="item-type"
        value={type}
        onChange={setType}
        hint="Decides the accounts its stock and its cost post to."
      />
      <CategoryField
        id="item-category"
        hint="Optional, your own grouping (e.g. Meats, Dry goods)."
        categories={categories}
      />
      <NameListField
        id="item-area"
        name="area"
        label="Storage area"
        hint="Optional. Where it is kept; groups the count sheet."
        names={areas}
        none="No area"
        add="New storage area…"
      />
      {canOpen ? (
        <div className="grid grid-cols-2 gap-2">
          <TextField
            id="item-opening-cost"
            name="openingCost"
            label={`Cost per ${unit === 'each' ? 'unit' : unit}`}
            placeholder="0.00"
            inputMode="decimal"
          />
          <TextField
            id="item-opening-qty"
            name="openingQty"
            label={`Opening stock (${unit})`}
            placeholder="0"
            inputMode="decimal"
          />
        </div>
      ) : null}
      <ReorderAndMaximum id="item" base={base} />
      {canOpen ? (
        <Field
          label="Stock location"
          htmlFor="item-opening-location"
          hint="Where the opening stock is."
        >
          <Select
            name="openingLocationId"
            defaultValue={(venues.find((v) => v.id === locationId) ?? venues[0]!).id}
          >
            <SelectTrigger id="item-opening-location">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {venues.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      <InventoryAccountField id="item-account" type={type} />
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
      {canOpen ? (
        <div className="border-t pt-2">
          <AccountField
            id="item-opening-account"
            label="Opening stock recorded against"
            code="3900"
            name="Opening Balance Equity"
            hint="Opening stock goes on the books when the item is created: inventory up, this account up. A first count later books only the difference."
          />
        </div>
      ) : null}
      <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
      <ModalFooter>
        <ModalClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </ModalClose>
        <Button type="submit" disabled={fetcher.state !== 'idle'}>
          {fetcher.state !== 'idle' ? 'Creating…' : 'Create item'}
        </Button>
      </ModalFooter>
    </fetcher.Form>
  );
}

type Filter = 'all' | StockCategory | 'archived';
/** Once stock is counted here, an item without a level has none left. */
const NONE_LEFT = { qtyMilli: 0, valuedMilli: 0, valueMinor: 0 };

export default function Inventory({ loaderData }: Route.ComponentProps) {
  const {
    businessId,
    businessName,
    locationName,
    items,
    categories,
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
  const [params, setParams] = useSearchParams();
  // In the address, so the categories page can link to one: an id, `none`, or nothing for all.
  const group = params.get('category') ?? '';
  const inGroup = items.filter(
    (i) => !group || (group === 'none' ? i.categoryId === null : i.categoryId === group),
  );
  const groupName = group === 'none' ? 'No category' : categories.find((c) => c.id === group)?.name;
  const groupValue = inGroup.reduce((s, i) => s + (levelOf.get(i.id)?.valueMinor ?? 0), 0);
  const active = inGroup.filter((i) => i.isActive);
  const count = (f: Filter) =>
    f === 'all'
      ? active.length
      : f === 'archived'
        ? inGroup.length - active.length
        : active.filter((i) => i.category === f).length;
  const shown = inGroup
    .filter((i) => (filter === 'archived' ? !i.isActive : i.isActive))
    .filter((i) => filter === 'all' || filter === 'archived' || i.category === filter)
    .filter((i) =>
      `${i.name}\n${i.ownCategory ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()),
    );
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
        actions={
          canManage ? (
            <AddItem
              businessId={businessId}
              locationId={loaderData.locationId}
              venues={loaderData.venues}
              categories={categories}
              areas={namesInUse(items.map((i) => i.area))}
            />
          ) : undefined
        }
      />
      <StockNotice reconciliation={reconciliation} locationId={loaderData.locationId} quiet />
      <InventoryTabs />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Type" className="flex flex-wrap gap-1">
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
        <div className="flex flex-wrap gap-1">
          <select
            aria-label="Category"
            className={cn(selectClass, 'w-auto')}
            value={group}
            onChange={(e) => {
              const next = new URLSearchParams(params);
              if (e.target.value) next.set('category', e.target.value);
              else next.delete('category');
              setParams(next, { replace: true, preventScrollReset: true });
            }}
          >
            <option value="">All categories</option>
            {categories
              .filter((c) => c.isActive || c.id === group)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            <option value="none">No category</option>
          </select>
          <input
            type="search"
            aria-label="Search stock items"
            placeholder="Search stock items"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-4.5 w-32 rounded-md border bg-surface px-1.5 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
        </div>
      </div>
      {groupName ? (
        <p className="text-body text-muted-foreground">
          {groupName}: {formatMoney(groupValue)}
          {stockValue > 0 ? ` · ${((groupValue * 100) / stockValue).toFixed(1)}% of the stock` : ''}
        </p>
      ) : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Stock item</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Type</TableHead>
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
              <TableCell colSpan={10} className="text-center text-muted-foreground">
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
  level: { qtyMilli: number; valuedMilli: number; valueMinor: number } | undefined;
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
      <TableCell>{i.ownCategory ?? <span className="text-muted-foreground">–</span>}</TableCell>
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
        {level && unitCostOf(level.valuedMilli, level.valueMinor, i.baseUnit) !== null ? (
          <>
            {formatMoney(unitCostOf(level.valuedMilli, level.valueMinor, i.baseUnit)!)}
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
        {i.isActive && level && isOverMaximum(level.qtyMilli, i.maxMilli) ? (
          <div className="mt-0.5">
            <StatusPill tone="warning">Over maximum</StatusPill>
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
