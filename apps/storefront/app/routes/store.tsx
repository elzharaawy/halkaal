import { formatMinor, type PublicMenu } from '@tably/domain';
import { Card, CardContent, CardHeader, CardTitle } from '@tably/ui';
import { data } from 'react-router';
import { loadStorefront } from '../lib/api.server';
import { todayLabel } from '../lib/hours';
import type { Route } from './+types/store';

export async function loader({ params }: Route.LoaderArgs) {
  const found = await loadStorefront(params.slug);
  // Unknown, unpublished and unavailable storefronts look the same (phase 7 §11: no enumeration help).
  if (!found)
    throw data('No such storefront', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return data(
    { ...found, today: todayLabel(found.store) },
    // The menu and hours are public and may be held briefly by shared caches; nothing guest-specific is on the page.
    { headers: { 'Cache-Control': 'public, max-age=60' } },
  );
}

export function headers({ loaderHeaders, errorHeaders }: Route.HeadersArgs) {
  const h = errorHeaders ?? loaderHeaders;
  return { 'Cache-Control': h.get('Cache-Control') ?? 'no-store' };
}

export function meta({ data: d }: Route.MetaArgs) {
  if (!d) return [{ title: 'Not found · Tably' }];
  return [
    { title: `${d.store.name} · Order for pickup` },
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
  const { store, menu, today } = loaderData;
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
              {store.locationName} · Pickup{store.phone ? ` · ${store.phone}` : ''}
            </p>
          </div>
          <p data-testid="today" className="text-body-sm text-muted-foreground">
            {today}
          </p>
        </div>
      </header>
      <div className="mx-auto grid max-w-150 gap-3 px-3 py-3 md:grid-cols-[180px_1fr_320px]">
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
          {store.description ? <p className="text-muted-foreground">{store.description}</p> : null}
          {menu.categories.length === 0 ? (
            <p className="text-muted-foreground">
              The menu is being updated. Please check back soon.
            </p>
          ) : (
            menu.categories.map((c) => <Category key={c.id} category={c} />)
          )}
        </main>
        <aside>
          <Card className="sticky top-3">
            <CardHeader>
              <CardTitle>Your order</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-1 text-body-sm text-muted-foreground">
              <p>Online ordering opens soon.</p>
              <p>Prices are before tax; tax is added at checkout.</p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function Category({ category }: { category: PublicMenu['categories'][number] }) {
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
          <li
            key={item.id}
            data-testid="menu-item"
            className="flex flex-col gap-0.5 rounded-lg border border-border bg-surface p-2"
          >
            <span className="font-medium">{item.name}</span>
            {item.description ? (
              <p className="text-body-sm text-muted-foreground">{item.description}</p>
            ) : null}
            <span className="mt-0.5 font-semibold tabular-nums">
              {formatMinor(item.priceMinor)}
            </span>
          </li>
        ))}
      </ul>
    </section>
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
