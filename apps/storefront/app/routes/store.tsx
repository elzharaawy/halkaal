import { formatMinor, type OnlineCheckoutResult, type PublicMenu, type Quote } from '@tably/domain';
import { Modal } from '@tably/ui';
import { useState } from 'react';
import { data, useParams } from 'react-router';
import { ItemDialog } from '../components/item-dialog';
import { OrderCard } from '../components/order-card';
import { addLine, type BasketLine } from '../lib/basket';
import { humanSiteKey, loadStorefront, publicApi } from '../lib/api.server';
import { todayLabel } from '../lib/hours';
import { useBasket } from '../lib/use-basket';
import { useLiveMenu } from '../lib/use-live-menu';
import type { Route } from './+types/store';

/** The location page in the guest's own browser for 15 seconds; never in a shared cache. */
export const PAGE_CACHE = 'private, max-age=15';

export async function loader({ params, request }: Route.LoaderArgs) {
  const found = await loadStorefront(params.slug);
  // Unknown, unpublished and unavailable storefronts look the same (phase 7 §11: no enumeration help).
  if (!found)
    throw data('No such storefront', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return data(
    {
      ...found,
      // Opened from a table's QR code: the menu to read. Ordering from the table does not exist yet.
      atTable: new URL(request.url).searchParams.has('table'),
      today: todayLabel(found.store),
      humanSiteKey: humanSiteKey(),
    },
    // Nothing guest-specific is on the page, so the guest's browser may keep it briefly. Not shared caches: the page
    // carries its own CSP nonce, which must not be handed to every guest (the API's menu is shared-cacheable instead).
    { headers: { 'Cache-Control': PAGE_CACHE } },
  );
}

/**
 * Prices the basket, or places the order (`intent: 'checkout'`): the browser posts here and this server asks the API
 * (the browser never talks to the API). Never cached. The guest's address is passed on so the API's rate limits count
 * guests (when it trusts this server).
 */
export async function action({ request, params }: Route.ActionArgs) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const forwarded = request.headers.get('x-forwarded-for');
  const fwd: Record<string, string> = forwarded ? { 'x-forwarded-for': forwarded } : {};
  const headers = { 'Cache-Control': 'no-store' };
  const slug = encodeURIComponent(params.slug);
  if (body?.intent === 'checkout') {
    const { intent: _intent, ...order } = body;
    const res = await publicApi<OnlineCheckoutResult>(`/storefronts/${slug}/orders`, {
      method: 'POST',
      body: JSON.stringify(order),
      headers: fwd,
    });
    if (res.data) return data({ placed: { token: res.data.token } }, { headers });
    return data(
      {
        error:
          res.status === 409 || res.status === 400 || res.status === 403 || res.status === 503
            ? (res.error ?? 'Your order could not be placed')
            : res.status === 429
              ? res.code === 'TOO_MANY_ORDERS_FOR_PHONE'
                ? (res.error ?? 'Too many orders from this phone number today')
                : 'Too many orders from here: wait a few minutes'
              : 'Your order could not be placed right now: try again',
      },
      { status: res.status === 404 ? 404 : 200, headers },
    );
  }
  const res = await publicApi<Quote>(`/storefronts/${slug}/quotes`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: fwd,
  });
  if (res.data) return data({ quote: res.data }, { headers });
  return data(
    {
      error:
        res.status === 409 || res.status === 400
          ? (res.error ?? 'Your order could not be priced')
          : res.status === 429
            ? 'Too many changes at once: wait a moment'
            : 'Your order could not be priced right now',
    },
    { status: res.status === 404 ? 404 : 200, headers },
  );
}

export function headers({ actionHeaders, loaderHeaders, errorHeaders }: Route.HeadersArgs) {
  // A quote or a checkout (its answer holds the guest's status link) is never cached, whatever the page allows.
  if (actionHeaders.has('Cache-Control')) return { 'Cache-Control': 'no-store' };
  const h = errorHeaders ?? loaderHeaders;
  return { 'Cache-Control': h.get('Cache-Control') ?? 'no-store' };
}

export function meta({ data: d }: Route.MetaArgs) {
  if (!d) return [{ title: 'Not found · Tably' }];
  return [
    { title: `${d.store.name} · ${d.atTable ? 'Menu' : 'Order for pickup'}` },
    ...(d.store.description ? [{ name: 'description', content: d.store.description }] : []),
  ];
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /^[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

const anchor = (id: string) => `c-${id}`;

/** The location page (design `store-menu`): menu by category, today's hours. Text is rendered as text, never HTML. */
export default function Store({ loaderData }: Route.ComponentProps) {
  const { humanSiteKey: siteKey, atTable } = loaderData;
  const { store, menu, today } = useLiveMenu(loaderData.store.slug, loaderData);
  const [lines, update] = useBasket(store.slug);
  return (
    <div className="min-h-dvh bg-background text-foreground">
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
              {store.locationName} · {atTable ? 'Menu' : 'Pickup'}
              {store.phone ? ` · ${store.phone}` : ''}
            </p>
          </div>
          <p data-testid="today" className="text-body-sm text-muted-foreground">
            {today}
          </p>
        </div>
      </header>
      <div
        className={`mx-auto grid max-w-150 gap-3 px-3 py-3 ${atTable ? 'md:grid-cols-[180px_1fr]' : 'md:grid-cols-[180px_1fr_320px]'}`}
      >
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
        <main className="flex min-w-0 flex-col gap-4">
          {atTable ? (
            <p role="note" className="rounded-md bg-primary-soft px-2 py-1">
              Have a look at the menu. To order, ask your server. Prices are before tax.
            </p>
          ) : null}
          {store.description ? <p className="text-muted-foreground">{store.description}</p> : null}
          {menu.categories.length === 0 ? (
            <p className="text-muted-foreground">
              The menu is being updated. Please check back soon.
            </p>
          ) : (
            menu.categories.map((c) => (
              <Category
                key={c.id}
                category={c}
                onAdd={atTable ? null : (line) => update((now) => addLine(now, line))}
              />
            ))
          )}
        </main>
        {atTable ? null : (
          <aside>
            <OrderCard
              store={store}
              menu={menu}
              lines={lines}
              update={update}
              humanSiteKey={siteKey}
            />
          </aside>
        )}
      </div>
    </div>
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

export function ErrorBoundary() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-90 flex-col items-center justify-center gap-2 p-3 text-center">
      <h1 className="text-2xl font-semibold">We couldn’t find that restaurant</h1>
      <p className="text-muted-foreground">
        Check the link, or ask the restaurant for its ordering page.
      </p>
    </main>
  );
}
