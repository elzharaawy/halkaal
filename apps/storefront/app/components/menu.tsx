import { formatMinor, type PublicMenu, type PublicStorefront } from '@tably/domain';
import { Modal } from '@tably/ui';
import { useState } from 'react';
import { useParams } from 'react-router';
import type { BasketLine } from '../lib/basket';
import { ItemDialog } from './item-dialog';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /^[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

const anchor = (id: string) => `c-${id}`;

/** The restaurant's name, where the guest is (`what`: "Pickup", "Menu", "Table 7") and today's hours. */
export function StoreHeader({
  store,
  what,
  today,
}: {
  store: PublicStorefront;
  what: string;
  today: string;
}) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-150 items-center gap-2 px-3 py-2">
        <div
          className="flex size-6 items-center justify-center rounded-lg bg-primary font-semibold text-on-primary"
          aria-hidden
        >
          {initials(store.name)}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="truncate text-xl font-semibold">{store.name}</h1>
          <p className="text-body-sm text-muted-foreground">
            {store.locationName} · {what}
            {store.phone ? ` · ${store.phone}` : ''}
          </p>
        </div>
        <p data-testid="today" className="text-body-sm text-muted-foreground">
          {today}
        </p>
      </div>
    </header>
  );
}

export function CategoryNav({ menu }: { menu: PublicMenu }) {
  return (
    <nav aria-label="Menu categories" className="hidden md:block">
      <ul className="sticky top-3 flex flex-col gap-0.5">
        {menu.categories.map((c) => (
          <li key={c.id}>
            <a
              href={`#${anchor(c.id)}`}
              className="block rounded-md px-1.5 py-1 text-body-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {c.name}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function MenuList({
  menu,
  onAdd,
}: {
  menu: PublicMenu;
  /** Null: the menu only. */
  onAdd: ((line: BasketLine) => void) | null;
}) {
  return menu.categories.length === 0 ? (
    <p className="text-muted-foreground">The menu is being updated. Please check back soon.</p>
  ) : (
    menu.categories.map((c) => <Category key={c.id} category={c} onAdd={onAdd} />)
  );
}

function Category({
  category,
  onAdd,
}: {
  category: PublicMenu['categories'][number];
  /** Null: the menu only. */
  onAdd: ((line: BasketLine) => void) | null;
}) {
  return (
    <section
      id={anchor(category.id)}
      aria-labelledby={`${anchor(category.id)}-h`}
      className="scroll-mt-3"
    >
      <h2 id={`${anchor(category.id)}-h`} className="mb-1.5 text-lg font-semibold">
        {category.name}
      </h2>
      <ul className="grid gap-1.5">
        {category.items.map((item) => (
          <MenuItem key={item.id} item={item} onAdd={onAdd} />
        ))}
      </ul>
    </section>
  );
}

function MenuItem({
  item,
  onAdd,
}: {
  item: PublicMenu['categories'][number]['items'][number];
  /** Null: the menu only. */
  onAdd: ((line: BasketLine) => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const { slug } = useParams();
  return (
    <li data-testid="menu-item">
      <Modal open={open} onOpenChange={setOpen}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex w-full gap-1.5 rounded-lg border border-border bg-surface p-2 text-left hover:border-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium">{item.name}</span>
            {item.description ? (
              <span className="text-body-sm text-muted-foreground">{item.description}</span>
            ) : null}
            <span className="mt-0.5 font-semibold tabular-nums">
              {formatMinor(item.priceMinor)}
            </span>
          </span>
          {item.photoId ? (
            <img
              src={`/${slug}/photos/${item.photoId}`}
              alt=""
              loading="lazy"
              width={96}
              height={72}
              className="h-9 w-12 shrink-0 rounded-md bg-muted object-cover"
            />
          ) : null}
        </button>
        {open ? (
          <ItemDialog
            item={item}
            photoUrl={item.photoId ? `/${slug}/photos/${item.photoId}?size=full` : null}
            onAdd={
              onAdd &&
              ((line) => {
                onAdd(line);
                setOpen(false);
              })
            }
          />
        ) : null}
      </Modal>
    </li>
  );
}

export function NoStorefront() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-90 flex-col items-center justify-center gap-2 p-3 text-center">
      <h1 className="text-2xl font-semibold">We couldn’t find that restaurant</h1>
      <p className="text-muted-foreground">
        Check the link, or ask the restaurant for its ordering page.
      </p>
    </main>
  );
}
