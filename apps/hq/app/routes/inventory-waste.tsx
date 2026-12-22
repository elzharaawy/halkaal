import {
  formatQuantity,
  WASTE_REASON_LABEL,
  LOGGED_WASTE_REASONS,
  type StockBaseUnit,
  type StockItem,
  type StockLevelRow as StockLevel,
  type StockWasteList,
  type WasteReason,
} from '@tably/domain';
import {
  Button,
  Card,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type BadgeTone,
} from '@tably/ui';
import { Plus, Search } from 'lucide-react';
import { useId, useState } from 'react';
import { useFetcher } from 'react-router';
import {
  Field,
  FormError,
  InventoryTabs,
  PageHeader,
  fail,
  useDialogState,
  usePermissions,
  type ActionResult,
} from '../components/bits';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { COUNT_UNIT, readQuantity } from '../lib/quantity';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-waste';

export const meta: Route.MetaFunction = () => [{ title: 'Waste · Tably HQ' }];

export const handle: PageHandle = { section: 'Inventory', title: 'Waste' };

const DAYS = 30;

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const waste = await apiOrThrow<StockWasteList>(
    context,
    `/locations/${data.locationId}/stock-waste?days=${DAYS}`,
  );
  return {
    waste,
    locationId: data.locationId,
    locationName: data.locationName,
    items: data.items.filter((i) => i.isActive),
    levels: data.levels,
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const stockItemId = text(form, 'stockItemId');
  if (!stockItemId) return fail('Choose the stock item that was wasted');
  const base = text(form, 'baseUnit') as StockBaseUnit;
  const qty = readQuantity(text(form, 'quantity'), base, COUNT_UNIT[base]);
  if (!qty) return fail(`Say how much was wasted, like 0.4 ${COUNT_UNIT[base]}`);
  const reason = text(form, 'reason') as WasteReason;
  if (!(LOGGED_WASTE_REASONS as readonly string[]).includes(reason)) return fail('Choose a reason');
  const result = await api(context, `/locations/${text(form, 'locationId')}/stock-waste`, {
    method: 'POST',
    body: { stockItemId, qtyMilli: qty, reason, note: text(form, 'note') || null },
  });
  return result.ok ? { ok: true } : fail(result.error?.message ?? 'Something went wrong');
}

export const REASON_TONE: Record<WasteReason, BadgeTone> = {
  spoiled: 'warning',
  dropped: 'info',
  overproduced: 'neutral',
  staff_meal: 'success',
  other: 'neutral',
  not_collected: 'danger',
};

const when = (iso: string) => {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`;
};

/** What the wasted quantity costs at the item's average cost here (0 with nothing on hand). */
function costAt(level: StockLevel | undefined, qtyMilli: number): number {
  if (!level || level.qtyMilli <= 0) return 0;
  if (qtyMilli >= level.qtyMilli) return level.valueMinor;
  return Math.round((level.valueMinor * qtyMilli) / level.qtyMilli);
}

/** A stock item picker: type to search, pick from the matches. */
function ItemSearch({
  items,
  value,
  onChange,
}: {
  items: StockItem[];
  value: StockItem | null;
  onChange: (item: StockItem | null) => void;
}) {
  const [query, setQuery] = useState(value?.name ?? '');
  const [open, setOpen] = useState(false);
  const listId = useId();
  const q = query.trim().toLowerCase();
  const matches = (q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items).slice(0, 8);
  return (
    <div className="relative">
      <Search
        aria-hidden
        className="pointer-events-none absolute left-1.5 top-1/2 size-2 -translate-y-1/2 text-muted-foreground"
      />
      <input
        id="waste-item"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        className="h-4.5 w-full rounded-md border border-border bg-surface pl-4.5 pr-1.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-primary"
        placeholder="Search stock items"
        value={query}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          if (value && e.target.value !== value.name) onChange(null);
        }}
      />
      {open && matches.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-10 mt-0.5 max-h-30 w-full overflow-auto rounded-md border border-border bg-surface p-0.5 shadow-md"
        >
          {matches.map((i) => (
            <li
              key={i.id}
              role="option"
              aria-selected={value?.id === i.id}
              className="cursor-pointer rounded-sm px-1 py-0.75 text-body hover:bg-muted aria-selected:bg-primary-soft"
              // mousedown, not click: the input's blur would close the list first
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(i);
                setQuery(i.name);
                setOpen(false);
              }}
            >
              {i.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function LogWaste({
  locationId,
  items,
  levels,
}: {
  locationId: string;
  items: StockItem[];
  levels: StockLevel[];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const [item, setItem] = useState<StockItem | null>(null);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<WasteReason>('spoiled');
  const base = (item?.baseUnit ?? 'g') as StockBaseUnit;
  const unit = COUNT_UNIT[base] === 'l' ? 'L' : COUNT_UNIT[base];
  const qty = item ? readQuantity(quantity, base, COUNT_UNIT[base]) : null;
  const level = item ? levels.find((l) => l.stockItemId === item.id) : undefined;
  const cost = qty ? costAt(level, qty) : null;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setItem(null);
          setQuantity('');
          setReason('spoiled');
        }
      }}
    >
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Log waste
        </Button>
      </ModalTrigger>
      <ModalContent title="Log waste">
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="locationId" value={locationId} />
          <input type="hidden" name="stockItemId" value={item?.id ?? ''} />
          <input type="hidden" name="baseUnit" value={base} />
          <Field label="Stock item" htmlFor="waste-item">
            <ItemSearch items={items} value={item} onChange={setItem} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Quantity" htmlFor="waste-qty">
              <div className="relative">
                <input
                  id="waste-qty"
                  name="quantity"
                  inputMode="decimal"
                  autoComplete="off"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="h-4.5 w-full rounded-md border border-border bg-surface pl-1.5 pr-5 text-body tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
                <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-body text-muted-foreground">
                  {unit}
                </span>
              </div>
            </Field>
            <Field label="Cost" htmlFor="waste-cost">
              <div
                id="waste-cost"
                className="flex h-4.5 items-center rounded-md border border-border bg-muted px-1.5 text-body text-muted-foreground"
              >
                {cost === null
                  ? 'At average cost'
                  : cost === 0
                    ? '$0.00 · none on hand'
                    : `${formatMoney(cost)} at average cost`}
              </div>
            </Field>
          </div>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">Reason</legend>
            <div className="flex flex-wrap gap-1">
              {LOGGED_WASTE_REASONS.map((r) => (
                <label key={r} className="cursor-pointer">
                  <input
                    type="radio"
                    name="reason"
                    value={r}
                    checked={reason === r}
                    onChange={() => setReason(r)}
                    className="peer sr-only"
                  />
                  <span className="inline-flex h-4.5 items-center rounded-full border border-border px-2 text-body peer-checked:border-primary peer-checked:bg-primary-soft peer-checked:text-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                    {WASTE_REASON_LABEL[r]}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Note (optional)" htmlFor="waste-note">
            <input
              id="waste-note"
              name="note"
              maxLength={200}
              placeholder="Left out of the fridge overnight"
              className="h-4.5 w-full rounded-md border border-border bg-surface px-1.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
          </Field>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter className="items-center sm:justify-between">
            <p className="text-body-sm text-muted-foreground">
              {cost
                ? `Posts: Waste and spoilage +${formatMoney(cost)}, Inventory −${formatMoney(cost)}`
                : 'Posts to Waste and spoilage at the average cost'}
            </p>
            <div className="flex gap-1">
              <ModalClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </ModalClose>
              <Button type="submit" disabled={fetcher.state !== 'idle' || !item}>
                {fetcher.state !== 'idle' ? 'Logging…' : 'Log waste'}
              </Button>
            </div>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function InventoryWaste({ loaderData }: Route.ComponentProps) {
  const { waste, locationId, locationName, items, levels } = loaderData;
  const canLog = usePermissions().includes('inventory:receive');
  return (
    <>
      <PageHeader
        description={`Stock thrown away at ${locationName} in the last ${DAYS} days: ${formatMoney(waste.totalMinor)} at average cost.`}
        actions={canLog ? <LogWaste locationId={locationId} items={items} levels={levels} /> : null}
      />
      <InventoryTabs />
      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Stock item</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Logged by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {waste.waste.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-4 text-center text-muted-foreground">
                  No waste logged in the last {DAYS} days.
                </TableCell>
              </TableRow>
            ) : (
              waste.waste.map((w) => (
                <TableRow key={w.id}>
                  <TableCell className="whitespace-nowrap">{when(w.occurredAt)}</TableCell>
                  <TableCell>
                    <div className="font-medium">{w.stockItemName}</div>
                    {w.note ? (
                      <div className="text-body-sm text-muted-foreground">{w.note}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatQuantity(w.qtyMilli, w.baseUnit)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(w.valueMinor)}
                  </TableCell>
                  <TableCell>
                    <StatusPill tone={REASON_TONE[w.reason]}>
                      {WASTE_REASON_LABEL[w.reason]}
                    </StatusPill>
                  </TableCell>
                  <TableCell>{w.loggedByName}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
