import { UtensilsCrossed } from 'lucide-react';

export function headers() {
  // The same for everyone, but it carries the page's CSP nonce: the browser may keep it, shared caches may not.
  return { 'Cache-Control': 'private, max-age=300' };
}

export function meta() {
  return [{ title: 'Order online · Tably' }];
}

/** The storefront site's root: each restaurant's page lives at `/<its address>`. */
export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-90 flex-col items-center justify-center gap-3 p-3 text-center">
      <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-on-primary">
        <UtensilsCrossed className="size-4" aria-hidden />
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">Order online</h1>
      <p className="text-muted-foreground">
        Use the link your restaurant gave you to see its menu and order for pickup.
      </p>
    </main>
  );
}
