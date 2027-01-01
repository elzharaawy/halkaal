import type { PosMenu } from '@tably/domain';
import { Button, cn, Input } from '@tably/ui';
import { Search, X } from 'lucide-react';
import type { PosItem } from './selection';

/** The most of one item that can be added at once (the same limit as the order routes). */
const MAX_QUANTITY = 99;
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

/** Without capitals and accents, so "caffe" finds "Caffè". */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/**
 * The items of every category with all the typed words in their name, those that start with them first.
 * Null: nothing is typed. It looks in the menu the tablet has, so it works offline.
 */
export function findItems(menu: PosMenu, typed: string): PosItem[] | null {
  const wanted = plain(typed);
  if (!wanted) return null;
  const words = wanted.split(/\s+/);
  const found = menu.categories
    .flatMap((c) => c.items)
    .map((item) => ({ item, name: plain(item.name) }))
    .filter(({ name }) => words.every((w) => name.includes(w)));
  const first = found.filter(({ name }) => name.startsWith(wanted));
  return [...first, ...found.filter((f) => !first.includes(f))].map((f) => f.item);
}

/** One more digit; one that would make it more than 99 (or start it with 0) does nothing. */
export function pressQuantity(typed: string, digit: string): string {
  const next = typed + digit;
  return next === '0' || Number(next) > MAX_QUANTITY ? typed : next;
}
export const quantityOf = (typed: string): number => (typed === '' ? 1 : Number(typed));

/** Above the items: find one by name, and how many the next tap adds. */
export function QuickAdd({
  search,
  onSearch,
  typed,
  onTyped,
  placeholder = 'Find an item',
}: {
  search: string;
  onSearch: (text: string) => void;
  /** The digits typed on the pad; '' is 1. */
  typed: string;
  onTyped: (typed: string) => void;
  placeholder?: string;
}) {
  const quantity = quantityOf(typed);
  // 40px with 8px between them: a finger has 48px for each.
  const key =
    "relative size-5 rounded-lg px-0 text-body after:absolute after:-inset-0.5 after:content-['']";
  const caption = 'text-body [@media(max-height:859px)]:sr-only';
  return (
    <div className="flex shrink-0 flex-wrap items-end gap-x-2 gap-y-1">
      <div className="grid min-w-23 flex-1 gap-0.5" role="search">
        <span className={cn(caption, 'font-medium')} aria-hidden>
          Search menu
        </span>
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-1.5 top-1/2 size-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search menu: find an item"
            placeholder={placeholder}
            autoComplete="off"
            enterKeyHint="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            // The next search replaces this one: the results stay after a tap, so nothing moves under a finger.
            onFocus={(e) => e.currentTarget.select()}
            // Puts the on-screen keyboard away.
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            className="h-6 rounded-lg px-4.5 text-body [&::-webkit-search-cancel-button]:hidden"
          />
          {search ? (
            <Button
              variant="ghost"
              className="absolute right-0 top-0 size-6 px-0"
              aria-label="Clear the search"
              onClick={() => onSearch('')}
            >
              <X aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="grid gap-0.5">
        <span className={cn(caption, 'text-caption text-muted-foreground')} aria-hidden>
          Quantity
        </span>
        <div
          className="flex min-h-6 flex-wrap items-center gap-1"
          role="group"
          aria-label="Quantity pad"
        >
          <output
            aria-label="Quantity to add"
            className="min-w-3 text-body font-semibold text-primary tabular-nums"
          >
            {quantity}×
          </output>
          {DIGITS.map((d) => (
            <Button
              key={d}
              variant="outline"
              className={cn(
                key,
                d === String(quantity) && 'border-primary bg-primary-soft text-primary',
              )}
              onClick={() => onTyped(pressQuantity(typed, d))}
            >
              {d}
            </Button>
          ))}
          <Button
            variant="outline"
            className={key}
            aria-label="Quantity back to 1"
            disabled={typed === ''}
            onClick={() => onTyped('')}
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}
