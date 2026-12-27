import {
  TABLE_REQUEST_SHOWN_HOURS,
  type PublicTableRequest,
  type TableStatus,
} from '@tably/domain';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/**
 * The orders this phone sent from its table: only their tokens are kept, in this browser, for as long as the API shows them.
 * The API answers what became of each; nobody else's order can be asked for.
 */
export interface Sent {
  token: string;
  at: number;
}
const KEEP_MS = TABLE_REQUEST_SHOWN_HOURS * 3_600_000;
/** The API answers at most this many at once. */
const MOST = 20;
const POLL_MS = 5_000;
const storageKey = (slug: string) => `tably-table-sent:${slug}`;

export function readSent(raw: string | null, now: number): Sent[] {
  try {
    const list = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    return list
      .filter(
        (s): s is Sent =>
          typeof (s as Sent | null)?.at === 'number' &&
          /^[A-Za-z0-9_-]{43}$/.test(String((s as Sent).token)) &&
          now - (s as Sent).at < KEEP_MS,
      )
      .slice(0, MOST);
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** The phone's own orders, newest first, asked again every 5 s while one waits; and `add` for one just sent. */
export function useSent(slug: string) {
  const raw = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(storageKey(slug)),
    () => null,
  );
  const add = useCallback(
    (token: string) => {
      const now = Date.now();
      const key = storageKey(slug);
      const kept = readSent(window.localStorage.getItem(key), now).filter((s) => s.token !== token);
      window.localStorage.setItem(
        key,
        JSON.stringify([{ token, at: now }, ...kept].slice(0, MOST)),
      );
      for (const l of listeners) l();
    },
    [slug],
  );

  const [requests, setRequests] = useState<PublicTableRequest[]>([]);
  useEffect(() => {
    const tokens = readSent(raw, Date.now()).map((s) => s.token);
    if (tokens.length === 0) return;
    let left = false;
    let timer: number | undefined;
    const ask = async () => {
      let waiting = true;
      if (document.visibilityState === 'visible')
        // A phone out of reach for a moment keeps what it shows and asks again.
        await fetch(`/${slug}/table-status`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tokens }),
          signal: AbortSignal.timeout(10_000),
        })
          .then((res) => (res.ok ? (res.json() as Promise<TableStatus>) : null))
          .then((status) => {
            if (!status || left) return;
            const found = status.requests.filter((r) => r !== null);
            setRequests(found);
            waiting = found.some((r) => r.status === 'pending');
          })
          .catch(() => undefined);
      if (waiting && !left) timer = window.setTimeout(() => void ask(), POLL_MS);
    };
    void ask();
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, [slug, raw]);

  return { requests, add };
}
