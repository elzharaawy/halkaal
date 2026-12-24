import { bulkMenuEditSchema, formatRate, MAX_BULK_ITEMS, type MenuItem } from '@tably/domain';
import {
  Button,
  cn,
  Input,
  Menu,
  MenuContent,
  MenuTrigger,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ChevronDown, Pencil } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useBlocker, useFetcher } from 'react-router';
import { FormError, MenuTabs, PageHeader, fail, type ActionResult } from '../components/bits';
import { selectClass } from '../components/po-form';
import { send, text } from '../lib/bank.server';
import {
  applyToMany,
  cellKey,
  cellState,
  columnLabel,
  planOf,
  type Column,
  type Edits,
  type Place,
} from '../lib/bulk-edit';
import { loadMenuContext } from '../lib/menu.server';
import { toMajor } from '../lib/money';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/menu-bulk';

export const meta: Route.MetaFunction = () => [{ title: 'Bulk edit · Tably HQ' }];
export const handle: PageHandle = { section: 'Menus', title: 'Bulk edit' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { menu, businessId, locationId, locations } = await loadMenuContext(request, context);
  const places = locations
    .filter((l) => l.businessId === businessId && l.kind === 'venue')
    .map((l): Place => ({ id: l.id, name: l.name }))
    // The location HQ is on comes first.
    .sort((a, b) => Number(b.id === locationId) - Number(a.id === locationId));
  return { menu, businessId, places };
}

const ID = /^[0-9a-f-]{36}$/;

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const businessId = text(form, 'businessId');
  let changes: unknown;
  try {
    changes = JSON.parse(text(form, 'changes'));
  } catch {
    return fail('Something went wrong');
  }
  const body = bulkMenuEditSchema.safeParse(changes);
  if (!ID.test(businessId) || !body.success) return fail('Something went wrong');
  return send(context, `/businesses/${businessId}/menu-items/bulk`, body.data, 'PATCH');
}

type Data = Route.ComponentProps['loaderData'];
/** Price columns shown at first; the Columns menu has the rest. */
const PLACES_SHOWN = 2;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export default function MenuBulk({ loaderData }: Route.ComponentProps) {
  // Another business is another menu: start again.
  return <BulkEdit key={loaderData.businessId} {...loaderData} />;
}

/** Change many items at once, with a preview before anything is saved (design `Menus – Bulk edit`). */
function BulkEdit({ menu, businessId, places }: Data) {
  const [edits, setEdits] = useState<Edits>({});
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [previewing, setPreviewing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const all = useMemo<Column[]>(
    () => [
      'base',
      ...places.map((p): Column => `price:${p.id}`),
      'tax',
      'station',
      ...places.map((p): Column => `sale:${p.id}`),
    ],
    [places],
  );
  const [hidden, setHidden] = useState<ReadonlySet<Column>>(
    () =>
      new Set([
        ...places.slice(PLACES_SHOWN).map((p): Column => `price:${p.id}`),
        ...places.slice(1).map((p): Column => `sale:${p.id}`),
      ]),
  );
  const columns = useMemo(() => all.filter((c) => !hidden.has(c)), [all, hidden]);

  const items = useMemo(() => {
    const order = new Map(menu.categories.map((c, i) => [c.id, i]));
    const at = (i: MenuItem) => order.get(i.categoryId) ?? menu.categories.length;
    return menu.items.filter((i) => i.isActive).toSorted((a, b) => at(a) - at(b));
  }, [menu]);
  const names = useMemo(() => new Map(menu.categories.map((c) => [c.id, c.name])), [menu]);
  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (i) => (!category || i.categoryId === category) && (!q || i.name.toLowerCase().includes(q)),
  );
  const chosen = shown.filter((i) => selected.has(i.id));
  const plan = useMemo(
    () => planOf({ ...menu, items }, places, edits),
    [menu, items, places, edits],
  );
  const dirty = plan.preview.length + plan.invalid;

  const fetcher = useFetcher<typeof action>();
  const [seen, setSeen] = useState(fetcher.data);
  if (fetcher.data !== seen) {
    setSeen(fetcher.data);
    if (fetcher.data?.ok) {
      setSaved(`Saved ${count(plan.preview.length, 'change')}.`);
      setEdits({});
      setSelected(new Set());
      setPreviewing(false);
    }
  }
  const busy = fetcher.state !== 'idle';

  // Nothing typed is lost by a stray click.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty > 0 && !busy && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('Leave without saving your changes?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (dirty === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const edit = useCallback((itemId: string, column: Column, value: string) => {
    setSaved(null);
    setEdits((e) => ({ ...e, [cellKey(itemId, column)]: value }));
  }, []);
  const pick = useCallback((itemId: string, on: boolean) => {
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  }, []);

  return (
    <>
      <PageHeader description="Change prices, tax, stations and what is on sale for many items at once. Prices are before tax. Nothing changes until you have seen the preview and saved." />
      <MenuTabs />
      {dirty > 0 ? (
        <div
          role="region"
          aria-label="Unsaved changes"
          className="sticky top-1 z-10 flex flex-wrap items-center gap-1.5 rounded-lg bg-warning-soft px-2 py-1.5"
        >
          <Pencil className="size-2.5 shrink-0 text-warning" aria-hidden />
          <p role="status" className="flex-1 text-body font-medium">
            {plan.preview.length > 0
              ? `${count(plan.preview.length, 'unsaved change')} across ${count(plan.items.length, 'item')}`
              : 'Nothing to save yet'}
            {plan.invalid > 0
              ? ` · ${count(plan.invalid, 'price')} can’t be read: use a price like 12.50`
              : ''}
            {plan.items.length > MAX_BULK_ITEMS
              ? ` · save at most ${MAX_BULK_ITEMS} items at a time`
              : ''}
          </p>
          <Button variant="ghost" onClick={() => setEdits({})}>
            Discard
          </Button>
          <Button
            disabled={
              plan.invalid > 0 || plan.preview.length === 0 || plan.items.length > MAX_BULK_ITEMS
            }
            onClick={() => setPreviewing(true)}
          >
            Preview changes
          </Button>
        </div>
      ) : saved ? (
        <p role="status" className="rounded-lg bg-success-soft px-2 py-1.5 text-body">
          {saved} The tablets and the online menu follow within about a minute; a location whose
          Relay is offline gets them when it is back.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          type="search"
          aria-label="Search items"
          placeholder="Search items"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-32 max-sm:w-full"
        />
        <select
          aria-label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className={cn(selectClass, 'w-auto')}
        >
          <option value="">Category: All</option>
          {menu.categories
            .filter((c) => items.some((i) => i.categoryId === c.id))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
        <Menu>
          <MenuTrigger asChild>
            <Button variant="outline">
              Columns <ChevronDown aria-hidden />
            </Button>
          </MenuTrigger>
          <MenuContent align="start" className="max-h-50 overflow-auto">
            {all.map((c) => (
              <label
                key={c}
                className="flex h-4.5 cursor-pointer items-center gap-1 px-1.5 text-body"
              >
                <input
                  type="checkbox"
                  className="size-2 accent-primary"
                  checked={!hidden.has(c)}
                  onChange={(e) => {
                    const next = new Set(hidden);
                    if (e.target.checked) next.delete(c);
                    else next.add(c);
                    setHidden(next);
                  }}
                />
                {columnLabel(c, places)}
              </label>
            ))}
          </MenuContent>
        </Menu>
        {chosen.length > 0 ? (
          <ManyBar
            menu={menu}
            places={places}
            columns={columns}
            n={chosen.length}
            onApply={(column, rule) => {
              const next = applyToMany(chosen, column, rule, edits);
              if (next) {
                setSaved(null);
                setEdits(next);
              }
              return next !== null;
            }}
          />
        ) : null}
      </div>

      <Table aria-label="Items">
        <TableHeader>
          <TableRow>
            <TableHead className="w-4">
              <input
                type="checkbox"
                aria-label="Select all items shown"
                className="size-2 accent-primary"
                checked={shown.length > 0 && chosen.length === shown.length}
                onChange={(e) =>
                  setSelected(e.target.checked ? new Set(shown.map((i) => i.id)) : new Set())
                }
              />
            </TableHead>
            <TableHead>Item</TableHead>
            <TableHead>Category</TableHead>
            {columns.map((c) => (
              <TableHead
                key={c}
                className={cn((c === 'base' || c.startsWith('price:')) && 'text-right')}
              >
                {columnLabel(c, places)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={3 + columns.length} className="text-muted-foreground">
                {items.length === 0 ? 'No menu items yet.' : 'No items match.'}
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((i) => (
            <ItemRow
              key={i.id}
              item={i}
              category={names.get(i.categoryId) ?? ''}
              columns={columns}
              places={places}
              menu={menu}
              // Only this row's cells, so typing in one does not draw the others again.
              edits={rowEdits(edits, i.id, columns)}
              selected={selected.has(i.id)}
              onEdit={edit}
              onPick={pick}
            />
          ))}
        </TableBody>
      </Table>

      <Modal open={previewing} onOpenChange={(o) => (busy ? undefined : setPreviewing(o))}>
        <ModalContent
          title={`Save ${count(plan.preview.length, 'change')}?`}
          description={`Across ${count(plan.items.length, 'item')}. All of them are saved, or none. Orders already taken keep their prices.`}
          className="max-w-90"
        >
          <fetcher.Form method="post" className="grid gap-2">
            <input type="hidden" name="businessId" value={businessId} />
            <input
              type="hidden"
              name="changes"
              value={previewing ? JSON.stringify({ items: plan.items }) : ''}
            />
            <div className="max-h-[50dvh] overflow-auto">
              <Table aria-label="Preview">
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead className="text-right">Now</TableHead>
                    <TableHead className="text-right">Becomes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plan.preview.map((r) => (
                    <TableRow key={r.key}>
                      <TableCell className="font-medium">{r.itemName}</TableCell>
                      <TableCell>
                        {r.what}
                        {r.note ? (
                          <span className="block text-body-sm text-muted-foreground">{r.note}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">
                        {r.from}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {r.to}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
            <ModalFooter>
              <ModalClose asChild>
                <Button variant="outline" disabled={busy}>
                  Keep editing
                </Button>
              </ModalClose>
              <Button type="submit" disabled={busy || plan.preview.length === 0}>
                {busy ? 'Saving…' : 'Save changes'}
              </Button>
            </ModalFooter>
          </fetcher.Form>
        </ModalContent>
      </Modal>
    </>
  );
}

/** A row's own edits as one text: the same text while nothing in the row changes, so `memo` can skip it. */
const rowEdits = (edits: Edits, itemId: string, columns: readonly Column[]) =>
  JSON.stringify([...columns, 'base' as const].map((c) => edits[cellKey(itemId, c)] ?? null));

const ItemRow = memo(function ItemRow({
  item,
  category,
  columns,
  places,
  menu,
  edits: packed,
  selected,
  onEdit,
  onPick,
}: {
  item: MenuItem;
  category: string;
  columns: Column[];
  places: Place[];
  menu: Data['menu'];
  edits: string;
  selected: boolean;
  onEdit: (itemId: string, column: Column, value: string) => void;
  onPick: (itemId: string, on: boolean) => void;
}) {
  const values = JSON.parse(packed) as (string | null)[];
  const edits: Edits = Object.fromEntries(
    [...columns, 'base' as const].flatMap((c, n) =>
      values[n] == null ? [] : [[cellKey(item.id, c), values[n]]],
    ),
  );
  const base = cellState(item, 'base', edits);
  return (
    <TableRow data-testid="bulk-row" data-state={selected ? 'selected' : undefined}>
      <TableCell>
        <input
          type="checkbox"
          aria-label={`Select ${item.name}`}
          className="size-2 accent-primary"
          checked={selected}
          onChange={(e) => onPick(item.id, e.target.checked)}
        />
      </TableCell>
      <TableCell className="font-medium">{item.name}</TableCell>
      <TableCell className="text-muted-foreground">{category}</TableCell>
      {columns.map((c) => {
        const cell = cellState(item, c, edits);
        const label = `${columnLabel(c, places)}, ${item.name}`;
        const mark = cell.invalid
          ? 'border-danger bg-danger-soft font-semibold'
          : cell.changed
            ? 'border-warning bg-warning-soft font-semibold'
            : '';
        if (c.startsWith('sale:'))
          return (
            <TableCell key={c}>
              <span
                className={cn(
                  'inline-flex rounded-full border border-transparent p-0.5',
                  cell.changed && 'border-warning bg-warning-soft',
                )}
              >
                <Switch
                  aria-label={label}
                  checked={cell.value === 'yes'}
                  onCheckedChange={(on) => onEdit(item.id, c, on ? 'yes' : 'no')}
                />
              </span>
            </TableCell>
          );
        if (c === 'tax' || c === 'station')
          return (
            <TableCell key={c}>
              <ValueSelect
                menu={menu}
                column={c}
                label={label}
                value={cell.value}
                className={cn('min-w-18', mark)}
                onChange={(v) => onEdit(item.id, c, v)}
              />
            </TableCell>
          );
        return (
          <TableCell key={c} className="text-right">
            <Input
              aria-label={label}
              aria-invalid={cell.invalid || undefined}
              inputMode="decimal"
              value={cell.value}
              // No price of its own: the standard price, as it will be.
              placeholder={
                c === 'base' ? undefined : base.invalid ? toMajor(item.basePriceMinor) : base.value
              }
              onChange={(e) => onEdit(item.id, c, e.target.value)}
              className={cn('ml-auto w-13 text-right tabular-nums', mark)}
            />
          </TableCell>
        );
      })}
    </TableRow>
  );
});

function ValueSelect({
  menu,
  column,
  label,
  value,
  className,
  onChange,
}: {
  menu: Data['menu'];
  column: 'tax' | 'station';
  label: string;
  value: string;
  className?: string;
  onChange: (value: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(selectClass, className)}
    >
      {column === 'station' ? <option value="">No station</option> : null}
      {column === 'tax'
        ? menu.taxCategories
            .filter((t) => t.isActive || t.id === value)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} {formatRate(t.ratePpm)}
              </option>
            ))
        : menu.stations
            .filter((s) => s.isActive || s.id === value)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
    </select>
  );
}

/** One change for every selected item. It only fills the cells; saving still goes through the preview. */
function ManyBar({
  menu,
  places,
  columns,
  n,
  onApply,
}: {
  menu: Data['menu'];
  places: Place[];
  columns: Column[];
  n: number;
  onApply: (column: Column, rule: string) => boolean;
}) {
  const [picked, setPicked] = useState<Column | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const column = picked && columns.includes(picked) ? picked : columns[0];
  if (!column) return null;
  const sale = column.startsWith('sale:');
  const value =
    typed ??
    (column === 'tax' ? (menu.taxCategories.find((t) => t.isActive)?.id ?? '') : sale ? 'no' : '');
  return (
    <form
      aria-label="Change the selected items"
      className="flex flex-wrap items-center gap-1 rounded-lg bg-primary-soft px-1.5 py-0.5"
      onSubmit={(e) => {
        e.preventDefault();
        const ok = onApply(column, value);
        setError(!ok);
      }}
    >
      <span className="text-body font-medium">{n} selected</span>
      <select
        aria-label="Column to change"
        value={column}
        onChange={(e) => {
          setPicked(e.target.value as Column);
          setTyped(null);
          setError(false);
        }}
        className={cn(selectClass, 'w-auto')}
      >
        {columns.map((c) => (
          <option key={c} value={c}>
            {columnLabel(c, places)}
          </option>
        ))}
      </select>
      {column === 'tax' || column === 'station' ? (
        <ValueSelect
          menu={menu}
          column={column}
          label="New value"
          value={value}
          className="w-auto"
          onChange={setTyped}
        />
      ) : sale ? (
        <select
          aria-label="New value"
          value={value}
          onChange={(e) => setTyped(e.target.value)}
          className={cn(selectClass, 'w-auto')}
        >
          <option value="no">Sold out</option>
          <option value="yes">On sale</option>
        </select>
      ) : (
        <Input
          aria-label="New price or change"
          aria-invalid={error || undefined}
          placeholder="12.50, +5% or -0.50"
          value={value}
          onChange={(e) => {
            setTyped(e.target.value);
            setError(false);
          }}
          className="w-22"
        />
      )}
      <Button type="submit" size="sm" variant="outline">
        Apply
      </Button>
      {error ? (
        <span role="alert" className="text-body-sm text-danger">
          Type a price like 12.50, or a change like +5% or -0.50
        </span>
      ) : null}
    </form>
  );
}
