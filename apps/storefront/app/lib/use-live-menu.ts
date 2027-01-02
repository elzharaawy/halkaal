import type { PublicMenu, PublicStorefront } from '@tably/domain';
import { useEffect, useState } from 'react';
import { keepFresh } from './keep-fresh';

export interface LiveMenu {
  store: PublicStorefront;
  menu: PublicMenu;
  today: string;
}

/**
 * The page's menu and hours, read again while it stays open, so a sold-out item leaves a menu nobody reloads. A read
 * that fails (a phone out of reach for a moment) changes nothing: the page keeps what it has and asks again later.
 */
export function useLiveMenu<T extends LiveMenu>(slug: string, loaded: T): LiveMenu {
  const [read, setRead] = useState<{ after: T; now: LiveMenu } | null>(null);
  useEffect(() => {
    let left = false;
    const stop = keepFresh(() => {
      void fetch(`/${slug}/menu`, { signal: AbortSignal.timeout(10_000) })
        .then((res) => (res.ok ? (res.json() as Promise<LiveMenu>) : null))
        .catch(() => null)
        .then((now) => {
          if (now && !left) setRead({ after: loaded, now });
        });
    });
    return () => {
      left = true;
      stop();
    };
  }, [slug, loaded]);
  // The router loads the page again after a quote or a checkout: that is newer than what was read before it.
  return read?.after === loaded ? read.now : loaded;
}
