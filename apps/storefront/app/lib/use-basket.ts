import { useCallback, useSyncExternalStore } from 'react';
import { loadBasket, saveBasket, type BasketLine } from './basket';

/** Listeners of this tab; other tabs are heard through the `storage` event. */
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; lines: BasketLine[] }>();
const EMPTY: BasketLine[] = [];

function snapshot(slug: string): BasketLine[] {
  const raw = window.localStorage.getItem(`tably-basket:${slug}`);
  const hit = cache.get(slug);
  if (hit && hit.raw === raw) return hit.lines;
  const lines = loadBasket(window.localStorage, slug);
  cache.set(slug, { raw, lines });
  return lines;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** The basket of one storefront in this browser; empty on the server (the page is the same for every guest). */
export function useBasket(slug: string) {
  const lines = useSyncExternalStore(
    subscribe,
    () => snapshot(slug),
    () => EMPTY,
  );
  const update = useCallback(
    (change: (lines: BasketLine[]) => BasketLine[]) => {
      saveBasket(window.localStorage, slug, change(snapshot(slug)));
      for (const l of listeners) l();
    },
    [slug],
  );
  return [lines, update] as const;
}
