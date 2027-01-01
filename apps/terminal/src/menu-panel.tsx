import { courseName, type PosMenu } from '@tably/domain';
import { cn } from '@tably/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import {
  Chips,
  courseOptions,
  ItemPhoto,
  ModifierDialog,
  seatName,
  seatOptions,
} from './order-parts';
import { findItems, QuickAdd, quantityOf } from './quick-add';
import { formatMoney, type PosItem } from './selection';

export interface Chosen {
  item: PosItem;
  optionIds: string[];
  quantity: number;
  seat: number | null;
  course: number;
  note: string | null;
}

/**
 * The menu beside an order: categories, search, how many, whose seat and which course, and the items. A tap anywhere on a card
 * adds it; one with options asks for them first. It only reads the menu this tablet holds, so it works offline.
 */
export function MenuPanel({
  menu,
  covers,
  disabled,
  all = false,
  onAdd,
}: {
  menu: PosMenu;
  /** Seats to choose from; null when nobody sits at a table. */
  covers: number | null;
  disabled: boolean;
  /** A new order: starts with everything there is, and says which category an item is in. */
  all?: boolean;
  onAdd: (chosen: Chosen) => void;
}) {
  /** Null is the first: "All", or the first category. */
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  /** The digits on the quantity pad: how many the next tap adds. */
  const [typed, setTyped] = useState('');
  const [chosenSeat, setSeat] = useState<number | null>(null);
  const [course, setCourse] = useState(1);
  const [picking, setPicking] = useState<{ item: PosItem; quantity: number } | null>(null);

  const seat = covers !== null && chosenSeat !== null && chosenSeat <= covers ? chosenSeat : null;
  const category =
    menu.categories.find((c) => c.id === categoryId) ?? (all ? null : menu.categories[0]);
  const found = findItems(menu, search);
  const shown = found ?? category?.items ?? (all ? menu.categories.flatMap((c) => c.items) : []);
  const categoryOf = new Map(menu.categories.flatMap((c) => c.items.map((i) => [i.id, c.name])));

  const add = (item: PosItem, optionIds: string[], quantity: number, note: string) =>
    onAdd({ item, optionIds, quantity, seat, course, note: note || null });
  /** The pad is for one tap: it goes back to 1 at once, also when that tap opens the item's options. */
  const tap = (item: PosItem) => {
    const quantity = quantityOf(typed);
    setTyped('');
    if (item.modifierGroups.length > 0) setPicking({ item, quantity });
    else add(item, [], quantity, '');
  };

  return (
    <section
      aria-label="Menu"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-xl border bg-surface p-3 max-xl:p-2 [@media(max-height:859px)]:gap-1.25"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[24px] leading-4 font-semibold">Menu</h2>
        <p className="text-body text-muted-foreground" role="status">
          {shown.length} item{shown.length === 1 ? '' : 's'}
        </p>
      </div>
      <div
        className="flex shrink-0 gap-1 overflow-x-auto"
        role="tablist"
        aria-label="Menu categories"
      >
        {[...(all ? [{ id: null, name: 'All' }] : []), ...menu.categories].map((c) => (
          <button
            key={c.id ?? 'all'}
            type="button"
            role="tab"
            aria-selected={found === null && c.id === (category?.id ?? null)}
            onClick={() => {
              setSearch('');
              setCategoryId(c.id);
            }}
            className={cn(
              'h-6 shrink-0 rounded-lg border bg-surface px-2 text-body font-medium transition-colors hover:bg-muted',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
              all
                ? 'text-muted-foreground aria-selected:border-primary aria-selected:bg-primary-soft aria-selected:text-primary'
                : 'aria-selected:border-primary aria-selected:bg-primary aria-selected:text-on-primary',
            )}
          >
            {c.name}
          </button>
        ))}
      </div>
      <QuickAdd
        search={search}
        onSearch={setSearch}
        typed={typed}
        onTyped={setTyped}
        placeholder={all ? 'Search menu items…' : 'Find an item'}
      />
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Chips
          label="Course"
          value={course}
          options={courseOptions(menu.courseNames)}
          onChange={setCourse}
          format={(c) => courseName(menu.courseNames, c)}
        />
        {covers !== null ? (
          <Chips
            label="Seat"
            value={seat}
            options={seatOptions(covers)}
            format={seatName}
            onChange={setSeat}
          />
        ) : null}
      </div>

      <div
        className={cn(
          // Room for the ring of the focused card.
          '-m-0.5 grid min-h-20 flex-1 auto-rows-min grid-cols-2 gap-1.5 overflow-y-auto p-0.5 lg:grid-cols-3',
          !all && 'xl:grid-cols-4',
        )}
      >
        {shown.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            onClick={() => tap(item)}
            className={cn(
              'group flex flex-col gap-1 rounded-xl border bg-background p-1.5 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60',
              all ? 'min-h-19.5' : 'min-h-17.25',
            )}
          >
            <span className="flex w-full items-start justify-between">
              <ItemPhoto id={item.photoId} />
              {/* The whole card is the button: this only says so. */}
              <span
                className="flex size-6 items-center justify-center rounded-lg bg-primary-soft text-primary"
                aria-hidden
              >
                <Plus className="size-3" />
              </span>
            </span>
            <span className="text-body font-medium">{item.name}</span>
            {all ? (
              <span className="-mt-0.5 text-caption text-muted-foreground">
                {categoryOf.get(item.id)}
              </span>
            ) : null}
            <span className={cn('flex items-baseline gap-1', all ? 'mt-auto' : '-mt-0.5')}>
              <span className="text-body font-medium text-primary tabular-nums">
                {formatMoney(item.priceMinor)}
              </span>
              {item.modifierGroups.length > 0 ? (
                <span className="text-caption text-muted-foreground">Options</span>
              ) : null}
            </span>
          </button>
        ))}
        {shown.length === 0 ? (
          <p className="col-span-full text-body-lg text-muted-foreground">
            {found
              ? 'No item with that name.'
              : category
                ? 'Nothing available in this category.'
                : 'Nothing on the menu yet. Add items in HQ.'}
          </p>
        ) : null}
      </div>

      {picking ? (
        <ModifierDialog
          item={picking.item}
          startQuantity={picking.quantity}
          stationName={menu.stations.find((st) => st.id === picking.item.stationId)?.name ?? null}
          onClose={() => setPicking(null)}
          onAdd={(ids, quantity, note) => {
            setPicking(null);
            add(picking.item, ids, quantity, note);
          }}
        />
      ) : null}
    </section>
  );
}
