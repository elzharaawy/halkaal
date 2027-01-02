import type { StockItem } from '@tably/domain';
import { Search } from 'lucide-react';
import { useId, useState } from 'react';

/** A stock item picker: type to search, pick from the matches. With `clearOnPick` it empties itself for the next one. */
export function ItemSearch({
  id,
  items,
  value = null,
  onChange,
  clearOnPick = false,
  placeholder = 'Search stock items',
  label,
}: {
  id: string;
  items: StockItem[];
  value?: StockItem | null;
  onChange: (item: StockItem | null) => void;
  clearOnPick?: boolean;
  placeholder?: string;
  /** Its name when no visible label points at it. */
  label?: string;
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
        id={id}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        className="h-4.5 w-full rounded-md border border-border bg-surface pl-4.5 pr-1.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-primary"
        placeholder={placeholder}
        value={query}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault(); // it would send the form around it
        }}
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
                setQuery(clearOnPick ? '' : i.name);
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
