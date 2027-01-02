import {
  costUnitLabel,
  formatQuantity,
  isOverMaximum,
  splitValueByPlace,
  unitCostOf,
  type StockItem,
  type StockItemUnit,
  type StockLevelRow,
  type StockMovements,
  type StoragePlace,
} from '@tably/domain';
import {
  Button,
  Card,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  CardContent,
  CardHeader,
  CardTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatTile,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { ArrowLeft, ArrowRightLeft, Star, Trash2 } from 'lucide-react';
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
import {
  CategoryField,
  InventoryAccountField,
  NameListField,
  namesInUse,
  ReorderAndMaximum,
  TypeField,
} from '../components/stock-fields';
import {
  MoveStock,
  PlaceField,
  PlaceKindPill,
  type PlaceChoice,
} from '../components/storage-places';
import { useClockOf } from '../components/location-clock';
import { api } from '../lib/api.server';
import { apiOrThrow } from '../lib/api.server';
import { loadInventoryContext, loadPlaces } from '../lib/inventory.server';
import { formatMoney } from '../lib/money';
import { CATEGORY_LABEL, COUNT_UNIT, UNIT_LABEL, readQuantity } from '../lib/quantity';
import { readItemFields } from '../lib/stock-form';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/inventory-item';

export const meta: Route.MetaFunction = () => [{ title: 'Stock item · Tably HQ' }];

export const handle: PageHandle = { section: 'Inventory', title: 'Stock item' };

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const item = data.items.find((i) => i.id === params.id);
  if (!item) throw new Response('Stock item not found', { status: 404 });
  const moves = await apiOrThrow<StockMovements>(
    context,
    `/locations/${data.locationId}/stock-items/${item.id}/movements?limit=50`,
  );
  return {
    ...data,
    item,
    movements: moves.movements,
    places: (await loadPlaces(context, data))?.places ?? [],
  };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function action({
  request,
  context,
  params,
}: Route.ActionArgs): Promise<ActionResult> {
  const form = await request.formData();
  const kind = text(form, 'kind');
  const baseUnit = text(form, 'baseUnit') as StockItem['baseUnit'];
  const done = (r: Awaited<ReturnType<typeof api>>): ActionResult =>
    r.ok ? { ok: true } : fail(r.error?.message ?? 'Something went wrong');
  if (kind === 'edit') {
    const fields = readItemFields(form, baseUnit);
    if (!fields.ok) return fail(fields.error);
    return done(
      await api(context, `/stock-items/${params.id}`, {
        method: 'PATCH',
        body: { ...fields.value, isActive: form.get('isActive') === 'on' },
      }),
    );
  }
  if (kind === 'addUnit') {
    const size = readQuantity(text(form, 'size'), baseUnit);
    if (!size) return fail(`Say how much one unit holds in ${UNIT_LABEL[baseUnit]}, like 25 kg`);
    return done(
      await api(context, `/stock-items/${params.id}/units`, {
        method: 'POST',
        body: { name: text(form, 'name'), factorMilli: size },
      }),
    );
  }
  if (kind === 'makeDefault')
    return done(
      await api(context, `/stock-item-units/${text(form, 'unitId')}`, {
        method: 'PATCH',
        body: { isDefault: true },
      }),
    );
  if (kind === 'transfer') {
    const qty = readQuantity(text(form, 'quantity'), baseUnit, COUNT_UNIT[baseUnit]);
    if (!qty) return fail(`Say how much to send, like 2 ${COUNT_UNIT[baseUnit]}`);
    const toLocationId = text(form, 'toLocationId');
    if (!toLocationId) return fail('Choose where to send it');
    return done(
      await api(context, `/locations/${text(form, 'fromLocationId')}/stock-transfers`, {
        method: 'POST',
        body: {
          stockItemId: params.id,
          toLocationId,
          fromPlaceId: text(form, 'fromPlaceId') || null,
          qtyMilli: qty,
          note: text(form, 'note') || null,
        },
      }),
    );
  }
  if (kind === 'deleteUnit')
    return done(
      await api(context, `/stock-item-units/${text(form, 'unitId')}`, { method: 'DELETE' }),
    );
  return fail('Unknown action');
}

function EditCard({
  item,
  categories,
  areas,
  canManage,
}: {
  item: StockItem;
  categories: { id: string; name: string; isActive: boolean }[];
  areas: string[];
  canManage: boolean;
}) {
  const fetcher = useFetcher<typeof action>();
  const [type, setType] = useState(item.category);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardContent>
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="edit" />
          <input type="hidden" name="baseUnit" value={item.baseUnit} />
          <fieldset disabled={!canManage} className="grid gap-2">
            <TextField id="name" name="name" label="Item name" defaultValue={item.name} required />
            <TextField
              id="sku"
              name="sku"
              label="SKU"
              defaultValue={item.sku ?? ''}
              hint={`Kept in ${UNIT_LABEL[item.baseUnit]}`}
            />
            <TypeField
              id="category"
              value={type}
              onChange={setType}
              hint="Decides the accounts. It can change while there is no stock on the books."
            />
            <InventoryAccountField id="account" type={type} />
            <div className="grid grid-cols-2 gap-2">
              <CategoryField
                id="own-category"
                hint="Your own grouping (e.g. Meats, Dry goods)."
                categories={categories}
                current={item.categoryId}
              />
              <NameListField
                id="area"
                name="area"
                label="Storage area"
                hint="Where it is kept; groups the count sheet."
                names={areas}
                none="No area"
                add="New storage area…"
                defaultValue={item.area}
              />
              <ReorderAndMaximum
                id="item"
                base={item.baseUnit}
                parMilli={item.parMilli}
                maxMilli={item.maxMilli}
              />
            </div>
            <label className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                name="isPrepared"
                defaultChecked={item.isPrepared}
                className="size-2 accent-primary"
              />
              Made in the kitchen
            </label>
            <label className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                name="isActive"
                defaultChecked={item.isActive}
                className="size-2 accent-primary"
              />
              In use (untick to archive)
            </label>
          </fieldset>
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          {canManage ? (
            <div className="flex items-center gap-1">
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                {fetcher.state !== 'idle' ? 'Saving…' : 'Save'}
              </Button>
              {fetcher.data?.ok && fetcher.state === 'idle' ? (
                <StatusPill tone="success">Saved</StatusPill>
              ) : null}
            </div>
          ) : null}
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

function UnitRow({
  unit,
  item,
  canManage,
}: {
  unit: StockItemUnit;
  item: StockItem;
  canManage: boolean;
}) {
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== 'idle';
  return (
    <TableRow>
      <TableCell className="font-medium">
        {unit.name}
        {unit.isDefault ? (
          <span className="ml-1 text-xs font-normal text-muted-foreground">default</span>
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatQuantity(unit.factorMilli, item.baseUnit)}
      </TableCell>
      <TableCell className="text-right">
        {canManage ? (
          <fetcher.Form method="post" className="inline-flex items-center gap-0.5">
            <input type="hidden" name="unitId" value={unit.id} />
            <input type="hidden" name="baseUnit" value={item.baseUnit} />
            {!unit.isDefault ? (
              <Button
                type="submit"
                name="kind"
                value="makeDefault"
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={`Make ${unit.name} the default`}
              >
                <Star aria-hidden /> Default
              </Button>
            ) : null}
            <Button
              type="submit"
              name="kind"
              value="deleteUnit"
              variant="ghost"
              size="icon"
              disabled={busy}
              aria-label={`Remove ${unit.name}`}
            >
              <Trash2 aria-hidden />
            </Button>
          </fetcher.Form>
        ) : null}
        {fetcher.data && !fetcher.data.ok ? (
          <div className="text-left">
            <FormError message={fetcher.data.error} />
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

function UnitsCard({ item, canManage }: { item: StockItem; canManage: boolean }) {
  const fetcher = useFetcher<typeof action>();
  return (
    <Card>
      <CardHeader>
        <CardTitle>How it is bought</CardTitle>
        <p className="text-body text-muted-foreground">
          What a supplier sells it in, and how much of the {UNIT_LABEL[item.baseUnit]} unit that
          holds. Recipes and counts always use {UNIT_LABEL[item.baseUnit]}.
        </p>
      </CardHeader>
      <CardContent className="grid gap-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Unit</TableHead>
              <TableHead className="text-right">Holds</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {item.units.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="text-center text-muted-foreground">
                  {item.isPrepared ? 'Made in house, never bought.' : 'No purchase units yet.'}
                </TableCell>
              </TableRow>
            ) : null}
            {item.units.map((u) => (
              <UnitRow key={u.id} unit={u} item={item} canManage={canManage} />
            ))}
          </TableBody>
        </Table>
        {canManage ? (
          <fetcher.Form
            key={fetcher.data?.ok ? `reset-${item.units.length}` : 'form'}
            method="post"
            className="grid gap-1 border-t pt-2"
          >
            <input type="hidden" name="kind" value="addUnit" />
            <input type="hidden" name="baseUnit" value={item.baseUnit} />
            <div className="flex items-end gap-1">
              <div className="flex-1">
                <TextField
                  id="unit-name"
                  name="name"
                  label="New unit"
                  hint="Bag 25 kg, Case of 12"
                  required
                />
              </div>
              <div className="w-14">
                <TextField id="unit-size" name="size" label="Holds" inputMode="decimal" required />
              </div>
              <Button type="submit" disabled={fetcher.state !== 'idle'}>
                Add
              </Button>
            </div>
            <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          </fetcher.Form>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Send some of this item to another location of the business, at the average cost. */
function TransferStock({
  item,
  fromLocationId,
  fromName,
  places,
  storage,
}: {
  item: StockItem;
  fromLocationId: string;
  fromName: string;
  places: { id: string; name: string }[];
  /** The storage places here: which one it leaves. There, it goes to where deliveries arrive. */
  storage: PlaceChoice[];
}) {
  const fetcher = useFetcher<typeof action>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const unit = COUNT_UNIT[item.baseUnit] === 'l' ? 'L' : COUNT_UNIT[item.baseUnit];
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <ArrowRightLeft aria-hidden /> Transfer
        </Button>
      </ModalTrigger>
      <ModalContent
        title={`Send ${item.name}`}
        description={`From ${fromName} to another location. It leaves at the average cost and arrives with that value; no journal entry (one business, one set of books).`}
      >
        <fetcher.Form method="post" className="grid gap-2">
          <input type="hidden" name="kind" value="transfer" />
          <input type="hidden" name="baseUnit" value={item.baseUnit} />
          <input type="hidden" name="fromLocationId" value={fromLocationId} />
          <div className="grid grid-cols-2 gap-2">
            <Field label="To" htmlFor="transfer-to">
              <Select name="toLocationId" defaultValue={places[0]?.id}>
                <SelectTrigger id="transfer-to">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {places.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField
              id="transfer-qty"
              name="quantity"
              label="Quantity"
              hint={`A bare number is ${unit}`}
              inputMode="decimal"
              required
            />
          </div>
          <PlaceField places={storage} id="transfer-from" name="fromPlaceId" label="Taken from" />
          <TextField id="transfer-note" name="note" label="Note (optional)" maxLength={200} />
          <FormError message={fetcher.data && !fetcher.data.ok ? fetcher.data.error : null} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle'}>
              {fetcher.state !== 'idle' ? 'Sending…' : 'Send stock'}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

export default function InventoryItem({ loaderData }: Route.ComponentProps) {
  const {
    item,
    items,
    categories,
    suppliers,
    levels,
    movements,
    locationName,
    locationId,
    otherLocations,
    places,
    counted,
  } = loaderData;
  const canReceive = usePermissions().includes('inventory:receive');
  const level = levels.find((l) => l.stockItemId === item.id);
  const avg = level ? unitCostOf(level.valuedMilli, level.valueMinor, item.baseUnit) : null;
  const canManage = usePermissions().includes('inventory:manage');
  const sellers = suppliers.flatMap((s) =>
    s.items
      .filter((x) => x.stockItemId === item.id)
      .map((x) => ({ supplier: s, line: x, unit: item.units.find((u) => u.id === x.unitId) })),
  );
  return (
    <>
      <PageHeader
        description={`${item.name} · ${CATEGORY_LABEL[item.category]} · kept in ${UNIT_LABEL[item.baseUnit]}${
          item.parMilli === null
            ? ''
            : ` · reorder at ${formatQuantity(item.parMilli, item.baseUnit)}`
        }`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/inventory">
                <ArrowLeft aria-hidden /> All stock items
              </Link>
            </Button>
            {canReceive && item.isActive && otherLocations.length > 0 ? (
              <TransferStock
                item={item}
                fromLocationId={locationId}
                fromName={locationName}
                places={otherLocations}
                storage={places}
              />
            ) : null}
            {canReceive && item.isActive && counted ? (
              <MoveStock
                key={item.id}
                locationId={locationId}
                places={places}
                items={items}
                levels={levels}
                item={item}
              />
            ) : null}
            {item.isPrepared ? (
              <Button asChild>
                <Link to={`/recipes/stock_item/${item.id}`}>Recipe</Link>
              </Button>
            ) : null}
          </>
        }
      />
      <InventoryTabs />
      <div className="grid gap-2 sm:grid-cols-3">
        <StatTile
          label={`On hand at ${locationName}`}
          value={
            level
              ? formatQuantity(level.qtyMilli, item.baseUnit)
              : `0 ${item.baseUnit === 'each' ? 'each' : item.baseUnit}`
          }
          detail={
            level && isOverMaximum(level.qtyMilli, item.maxMilli) ? (
              <StatusPill tone="warning">Over maximum</StatusPill>
            ) : undefined
          }
        />
        <StatTile
          label="Average cost"
          value={avg === null ? '—' : `${formatMoney(avg)} / ${costUnitLabel(item.baseUnit)}`}
        />
        <StatTile label="Value" value={level ? formatMoney(level.valueMinor) : '$0.00'} />
      </div>
      {places.length > 1 ? <WhereItIs item={item} level={level} places={places} /> : null}
      <div className="grid items-start gap-2 lg:grid-cols-2">
        <EditCard
          // Saved names join the lists, so the fields start again from what was saved.
          key={`${item.id}:${item.categoryId}:${item.area}`}
          item={item}
          categories={categories}
          areas={namesInUse(items.map((i) => i.area))}
          canManage={canManage}
        />
        <div className="grid min-w-0 gap-2">
          <UnitsCard item={item} canManage={canManage} />
          <Card>
            <CardHeader>
              <CardTitle>Suppliers</CardTitle>
            </CardHeader>
            <CardContent>
              {sellers.length === 0 ? (
                <p className="text-muted-foreground">
                  {item.isPrepared ? 'Made in house.' : 'No supplier sells this yet. '}
                  {!item.isPrepared ? (
                    <Link to="/purchasing/suppliers" className="text-primary hover:underline">
                      Add it to a supplier
                    </Link>
                  ) : null}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Supplier</TableHead>
                      <TableHead>Unit</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sellers.map(({ supplier, line, unit }) => (
                      <TableRow key={line.id}>
                        <TableCell className="font-medium">
                          <Link
                            to={`/purchasing/suppliers?supplier=${supplier.id}`}
                            className="hover:underline"
                          >
                            {supplier.name}
                          </Link>
                        </TableCell>
                        <TableCell>{unit?.name ?? '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.priceMinor === null ? '—' : formatMoney(line.priceMinor)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <MovementsCard
            item={item}
            movements={movements}
            locationId={locationId}
            locationName={locationName}
            places={places}
          />
        </div>
      </div>
    </>
  );
}

/** The quantity in each storage place, at the venue's one average cost (design `item-places`). */
function WhereItIs({
  item,
  level,
  places,
}: {
  item: StockItem;
  level: StockLevelRow | undefined;
  places: StoragePlace[];
}) {
  const held = level?.places ?? [];
  const value = splitValueByPlace(level?.valueMinor ?? 0, held);
  const rows = places
    .map((p) => ({ ...p, qtyMilli: held.find((h) => h.placeId === p.id)?.qtyMilli }))
    .filter((p) => p.isActive || p.qtyMilli);
  return (
    <Card className="overflow-hidden p-0">
      <CardHeader>
        <CardTitle>Where it is</CardTitle>
      </CardHeader>
      <Table aria-label="Where it is">
        <TableHeader>
          <TableRow>
            <TableHead>Place</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead className="text-right">On hand</TableHead>
            <TableHead className="text-right">Value</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((p) => (
            <TableRow key={p.id}>
              <TableCell>
                {p.name}
                {(p.qtyMilli ?? 0) < 0 ? (
                  <span className="block text-body-sm text-muted-foreground">
                    Sold here without a move
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                <PlaceKindPill kind={p.kind} />
              </TableCell>
              <TableCell
                className={`text-right tabular-nums ${(p.qtyMilli ?? 0) < 0 ? 'text-danger' : ''}`}
              >
                {formatQuantity(p.qtyMilli ?? 0, item.baseUnit)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(value.get(p.id) ?? 0)}
              </TableCell>
            </TableRow>
          ))}
          <TableRow className="font-semibold">
            <TableCell colSpan={2}>Total</TableCell>
            <TableCell className="text-right tabular-nums">
              {formatQuantity(level?.qtyMilli ?? 0, item.baseUnit)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatMoney(level?.valueMinor ?? 0)}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Card>
  );
}

const KIND_LABEL: Record<string, string> = {
  opening: 'Opening stock',
  receipt: 'Delivery',
  sale: 'Sale',
  waste: 'Waste',
  count_gain: 'Count: more than expected',
  count_loss: 'Count: less than expected',
  transfer_in: 'Transfer in',
  transfer_out: 'Transfer out',
  place_in: 'Moved here',
  place_out: 'Moved out',
  return: 'Return to stock',
  correction: 'Correction',
};

/** Carried inside the venue: a quantity, never a value. */
const isPlaceMove = (kind: string) => kind === 'place_in' || kind === 'place_out';

function MovementsCard({
  item,
  movements,
  locationId,
  locationName,
  places,
}: {
  item: StockItem;
  movements: StockMovements['movements'];
  locationId: string;
  locationName: string;
  places: StoragePlace[];
}) {
  const severalPlaces = places.length > 1;
  const clock = useClockOf()(locationId);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Movements at {locationName}</CardTitle>
      </CardHeader>
      <CardContent>
        {movements.length === 0 ? (
          <p className="text-muted-foreground">Nothing has moved yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>What</TableHead>
                {severalPlaces ? <TableHead>Place</TableHead> : null}
                <TableHead className="text-right">Quantity</TableHead>
                <TableHead className="text-right">Value</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {movements.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="whitespace-nowrap">
                    {clock.day(m.occurredAt)}
                    {m.byName ? (
                      <div className="text-xs text-muted-foreground">{m.byName}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {KIND_LABEL[m.kind] ?? m.kind}
                    {isPlaceMove(m.kind) && m.note ? (
                      <div className="text-xs text-muted-foreground">{m.note}</div>
                    ) : null}
                  </TableCell>
                  {severalPlaces ? <TableCell>{m.placeName}</TableCell> : null}
                  <TableCell
                    className={`text-right tabular-nums ${m.qtyMilli < 0 ? 'text-danger' : ''}`}
                  >
                    {m.qtyMilli > 0 ? '+' : ''}
                    {formatQuantity(m.qtyMilli, item.baseUnit)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {isPlaceMove(m.kind)
                      ? '–'
                      : `${m.valueMinor > 0 ? '+' : ''}${formatMoney(m.valueMinor)}`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
