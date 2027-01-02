import type { OnlineCheckoutResult, Quote } from '@tably/domain';
import { data } from 'react-router';
import { CategoryNav, MenuList, NoStorefront, StoreHeader } from '../components/menu';
import { OrderCard } from '../components/order-card';
import { addLine } from '../lib/basket';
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
      // Opened from a table's QR code without a code of its own (`/<slug>?table=…`): the menu to read. Where tables may
      // order, their codes open `/<slug>/t/<code>` (`table.tsx`).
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
    {
      title: `${d.store.name} · ${d.atTable || d.store.closedReason === 'off' ? 'Menu' : 'Order for pickup'}`,
    },
    ...(d.store.description ? [{ name: 'description', content: d.store.description }] : []),
  ];
}

/**
 * The location page (design `store-menu`): menu by category, today's hours, the basket. From a table's old QR code, or while
 * the restaurant takes no pickup orders, only the menu. Text is rendered as text, never HTML.
 */
export default function Store({ loaderData }: Route.ComponentProps) {
  const { humanSiteKey: siteKey, atTable } = loaderData;
  const { store, menu, today } = useLiveMenu(loaderData.store.slug, loaderData);
  const menuOnly = atTable || store.closedReason === 'off';
  const [lines, update] = useBasket(store.slug);
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <StoreHeader store={store} what={menuOnly ? 'Menu' : 'Pickup'} today={today} />
      <div
        className={`mx-auto grid max-w-150 gap-3 px-3 py-3 ${menuOnly ? 'md:grid-cols-[180px_1fr]' : 'md:grid-cols-[180px_1fr_320px]'}`}
      >
        <CategoryNav menu={menu} />
        <main className="flex min-w-0 flex-col gap-4">
          {menuOnly ? (
            <p role="note" className="rounded-md bg-primary-soft px-2 py-1">
              {atTable
                ? 'Have a look at the menu. To order, ask your server. Prices are before tax.'
                : `Have a look at the menu. We take no pickup orders on this page${store.phone ? `: to order, call ${store.phone}` : ''}. Prices are before tax.`}
            </p>
          ) : null}
          {store.description ? <p className="text-muted-foreground">{store.description}</p> : null}
          <MenuList
            menu={menu}
            onAdd={menuOnly ? null : (line) => update((now) => addLine(now, line))}
          />
        </main>
        {menuOnly ? null : (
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

export { NoStorefront as ErrorBoundary };
