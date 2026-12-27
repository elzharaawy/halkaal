import {
  formatQuantity,
  STORAGE_PLACE_KIND_LABEL,
  STORAGE_PLACE_KINDS,
  type StockItem,
  type StockLevelRow,
  type StoragePlace,
  type StoragePlaceKind,
} from '@tably/domain';
import {
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  StatusPill,
  type BadgeTone,
} from '@tably/ui';
import {
  Archive,
  Ellipsis,
  Pencil,
  Plus,
  RotateCcw,
  Truck,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';
import { COUNT_UNIT, readQuantity } from '../lib/quantity';
import {
  Field,
  FormError,
  TextField,
  useDialogState,
  useRecordId,
  type ActionResult,
} from './bits';
import { ItemSearch } from './item-search';
import { selectClass } from './po-form';

/* The dialogs here post to `/inventory/places`. */
const ACTION = '/inventory/places';

/** What the pages need to know of a place. */
export type PlaceChoice = Pick<StoragePlace, 'id' | 'name' | 'isActive' | 'isReceiving'>;

const KIND_TONE: Record<StoragePlaceKind, BadgeTone> = { store: 'info', kitchen: 'warning' };
export const PlaceKindPill = ({ kind }: { kind: StoragePlaceKind }) => (
  <StatusPill tone={KIND_TONE[kind]}>{STORAGE_PLACE_KIND_LABEL[kind]}</StatusPill>
);

/** The places a form can choose; one place is no choice. */
export const placesToChoose = <P extends PlaceChoice>(places: readonly P[]): P[] => {
  const active = places.filter((p) => p.isActive);
  return active.length > 1 ? active : [];
};

/** Which storage place, starting at the one where deliveries arrive. Not shown at a venue with one place. */
export function PlaceField({
  places,
  id,
  label = 'Storage place',
  name = 'placeId',
  hint,
  value,
  onChange,
}: {
  places: readonly PlaceChoice[];
  id: string;
  label?: string;
  name?: string;
  hint?: string;
  value?: string;
  onChange?: (placeId: string) => void;
}) {
  const choices = placesToChoose(places);
  if (choices.length === 0) return null;
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <select
        id={id}
        name={name}
        className={selectClass}
        {...(onChange
          ? { value, onChange: (e) => onChange(e.target.value) }
          : { defaultValue: choices.find((p) => p.isReceiving)?.id })}
      >
        {choices.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

const errorOf = (r: ActionResult | undefined) => (r && !r.ok ? r.error : null);

function PlaceFields({ place, prefix }: { place?: StoragePlace; prefix: string }) {
  return (
    <>
      <TextField
        id={`${prefix}-name`}
        name="name"
        label="Name"
        maxLength={40}
        defaultValue={place?.name}
        required
      />
      <Field
        label="Kind"
        htmlFor={`${prefix}-kind`}
        hint="A store keeps stock until it is moved. Food and drinks are made in a kitchen: a bar is a kitchen too."
      >
        <select
          id={`${prefix}-kind`}
          name="kind"
          className={selectClass}
          defaultValue={place?.kind ?? 'kitchen'}
        >
          {STORAGE_PLACE_KINDS.map((k) => (
            <option key={k} value={k}>
              {STORAGE_PLACE_KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

function Footer({ busy, children }: { busy: boolean; children: string }) {
  return (
    <ModalFooter>
      <ModalClose asChild>
        <Button type="button" variant="outline">
          Cancel
        </Button>
      </ModalClose>
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : children}
      </Button>
    </ModalFooter>
  );
}

export function NewPlace({ locationId }: { locationId: string }) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalTrigger asChild>
        <Button variant="outline">
          <Plus aria-hidden /> New place
        </Button>
      </ModalTrigger>
      <ModalContent title="New storage place">
        <fetcher.Form method="post" action={ACTION} className="grid gap-2">
          <input type="hidden" name="intent" value="add" />
          <input type="hidden" name="locationId" value={locationId} />
          <PlaceFields prefix="place-new" />
          <FormError message={errorOf(fetcher.data)} />
          <Footer busy={fetcher.state !== 'idle'}>Add place</Footer>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}

/** What can be changed on a place. What the API refuses (a place in use) is said under the menu. */
export function PlaceMenu({ place: p }: { place: StoragePlace }) {
  const change = useFetcher<ActionResult>();
  const edit = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(edit.data);
  const send = (what: string) =>
    void change.submit({ intent: what, id: p.id }, { method: 'post', action: ACTION });
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={`Change ${p.name}`}>
            <Ellipsis aria-hidden />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={() => setOpen(true)}>
            <Pencil aria-hidden /> Name and kind
          </MenuItem>
          {p.isActive && !p.isReceiving ? (
            <MenuItem onSelect={() => send('receiving')}>
              <Truck aria-hidden /> Deliveries arrive here
            </MenuItem>
          ) : null}
          {p.isActive && !p.isSalesDefault ? (
            <MenuItem onSelect={() => send('sales')}>
              <UtensilsCrossed aria-hidden /> Sales without a station take from here
            </MenuItem>
          ) : null}
          {p.isActive ? (
            <MenuItem onSelect={() => send('archive')}>
              <Archive aria-hidden /> Archive
            </MenuItem>
          ) : (
            <MenuItem onSelect={() => send('restore')}>
              <RotateCcw aria-hidden /> Restore
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      {change.data && !change.data.ok ? (
        <div className="w-30 text-left">
          <FormError message={change.data.error} />
        </div>
      ) : null}
      <Modal open={open} onOpenChange={setOpen}>
        <ModalContent title={`Change ${p.name}`}>
          <edit.Form method="post" action={ACTION} className="grid gap-2">
            <input type="hidden" name="intent" value="edit" />
            <input type="hidden" name="id" value={p.id} />
            <PlaceFields prefix="place-edit" place={p} />
            <FormError message={errorOf(edit.data)} />
            <Footer busy={edit.state !== 'idle'}>Save</Footer>
          </edit.Form>
        </ModalContent>
      </Modal>
    </>
  );
}

/** Which place a kitchen station takes from: saved as soon as it is chosen. */
export function StationPlace({
  locationId,
  station,
  places,
  usual,
  canEdit,
}: {
  locationId: string;
  station: { id: string; name: string; placeId: string | null };
  places: readonly PlaceChoice[];
  /** The place of sales without a station. */
  usual: string;
  canEdit: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const sending = fetcher.formData?.get('placeId');
  return (
    <>
      <select
        aria-label={`${station.name} takes stock from`}
        className={selectClass}
        disabled={!canEdit}
        value={typeof sending === 'string' ? sending : (station.placeId ?? '')}
        onChange={(e) =>
          void fetcher.submit(
            { intent: 'station', locationId, stationId: station.id, placeId: e.target.value },
            { method: 'post', action: ACTION },
          )
        }
      >
        <option value="">The usual place ({usual})</option>
        {places
          .filter((p) => p.isActive)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
      </select>
      <FormError message={errorOf(fetcher.data)} />
    </>
  );
}

interface MoveLine {
  item: StockItem;
  qty: string;
}

/** Carry stock from one place to another, several items at once (design `place-move`). */
export function MoveStock({
  locationId,
  places,
  items,
  levels,
  item,
}: {
  locationId: string;
  places: readonly PlaceChoice[];
  items: StockItem[];
  levels: readonly StockLevelRow[];
  /** The page is about this one: the move starts with it. */
  item?: StockItem;
}) {
  const fetcher = useFetcher<ActionResult>();
  const [open, setOpen] = useDialogState(fetcher.data);
  const id = useRecordId(fetcher.data);
  const choices = placesToChoose(places);
  const heldIn = (itemId: string, placeId: string) =>
    levels.find((l) => l.stockItemId === itemId)?.places.find((p) => p.placeId === placeId)
      ?.qtyMilli ?? 0;
  const start = () => {
    const first =
      (item && choices.find((p) => heldIn(item.id, p.id) > 0)) ??
      choices.find((p) => p.isReceiving) ??
      choices[0];
    return {
      from: first?.id ?? '',
      to: choices.find((p) => p.id !== first?.id)?.id ?? '',
      lines: item ? [{ item, qty: '' }] : ([] as MoveLine[]),
    };
  };
  const [form, setForm] = useState(start);
  if (choices.length === 0) return null;
  const { from, to, lines } = form;
  const fromName = choices.find((p) => p.id === from)?.name ?? '';
  const setLines = (next: MoveLine[]) => setForm((f) => ({ ...f, lines: next }));
  const view = lines.map((l) => {
    const unit = COUNT_UNIT[l.item.baseUnit];
    const qty = l.qty.trim() === '' ? null : readQuantity(l.qty, l.item.baseUnit, unit);
    const held = heldIn(l.item.id, from);
    return {
      ...l,
      unit: unit === 'l' ? 'L' : unit,
      qty,
      typed: l.qty,
      held,
      bad: l.qty.trim() !== '' && !qty,
      short: (qty ?? 0) > held,
    };
  });
  const ready = view.length > 0 && view.every((v) => v.qty && !v.short) && from !== to;
  const chosen = new Set(lines.map((l) => l.item.id));
  const select = (label: string, key: 'from' | 'to') => (
    <Field label={label} htmlFor={`move-${key}`}>
      <select
        id={`move-${key}`}
        className={selectClass}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      >
        {choices.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </Field>
  );
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setForm(start());
      }}
    >
      <ModalTrigger asChild>
        <Button>Move stock</Button>
      </ModalTrigger>
      <ModalContent title="Move stock">
        <fetcher.Form method="post" action={ACTION} className="grid gap-2">
          <input type="hidden" name="intent" value="move" />
          <input type="hidden" name="locationId" value={locationId} />
          <input
            type="hidden"
            name="move"
            value={JSON.stringify({
              id,
              fromPlaceId: from,
              toPlaceId: to,
              lines: view.map((v) => ({ stockItemId: v.item.id, qtyMilli: v.qty ?? 0 })),
            })}
          />
          <div className="grid grid-cols-2 gap-2">
            {select('From', 'from')}
            {select('To', 'to')}
          </div>
          {from === to ? (
            <p role="alert" className="text-body-sm text-danger">
              Choose two different places.
            </p>
          ) : null}
          {view.map((v, i) => (
            <div key={v.item.id} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <div className="truncate text-body font-medium">{v.item.name}</div>
                <div
                  className={`text-body-sm ${v.short || v.bad ? 'text-danger' : 'text-muted-foreground'}`}
                >
                  {v.bad
                    ? `Not an amount, like 6 ${v.unit}`
                    : `${v.short ? 'Only ' : ''}${formatQuantity(v.short ? Math.max(0, v.held) : v.held, v.item.baseUnit)} in ${fromName}`}
                </div>
              </div>
              <input
                aria-label={`Quantity of ${v.item.name}`}
                inputMode="decimal"
                autoComplete="off"
                placeholder={v.unit}
                value={v.typed}
                onChange={(e) =>
                  setLines(lines.map((l, k) => (k === i ? { ...l, qty: e.target.value } : l)))
                }
                className="h-4.5 w-14 rounded-md border bg-surface px-1.5 text-right text-body tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Leave out ${v.item.name}`}
                onClick={() => setLines(lines.filter((_, k) => k !== i))}
              >
                <X aria-hidden />
              </Button>
            </div>
          ))}
          <ItemSearch
            id="move-item"
            label="Add a stock item"
            placeholder="Add a stock item"
            clearOnPick
            items={items.filter((i) => i.isActive && !chosen.has(i.id))}
            onChange={(i) => (i ? setLines([...lines, { item: i, qty: '' }]) : undefined)}
          />
          <TextField id="move-note" name="note" label="Note (optional)" maxLength={200} />
          <p className="text-body-sm text-muted-foreground">
            Nothing is posted: the venue holds the same stock at the same cost.
          </p>
          <FormError message={errorOf(fetcher.data)} />
          <ModalFooter>
            <ModalClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </ModalClose>
            <Button type="submit" disabled={fetcher.state !== 'idle' || !ready}>
              {fetcher.state !== 'idle'
                ? 'Moving…'
                : `Move ${view.length} ${view.length === 1 ? 'item' : 'items'}`}
            </Button>
          </ModalFooter>
        </fetcher.Form>
      </ModalContent>
    </Modal>
  );
}
