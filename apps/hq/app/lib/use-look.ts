import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { lookCookie, parseLook, savedLook, lookText, type Look } from './look';

/** What the visitor's cookie said, while a page is made on the server (`entry.server.tsx`). */
export const LookOnServer = createContext('');

const listeners = new Set<() => void>();
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
/** The choice made on a browser that keeps no cookies: it holds until the page is loaded again. */
let unsaved: string | null = null;
const current = () => unsaved ?? savedLook(document.cookie);

/** The person's look and a way to change it. The cookie is the one place it is kept, so whoever shows it agrees. */
export function useLook(): [Look, (change: Partial<Look>) => void] {
  const onServer = useContext(LookOnServer);
  // In the browser the first render reads the same cookie as the server did.
  const saved = useSyncExternalStore(subscribe, current, () =>
    typeof document === 'undefined' ? onServer : current(),
  );
  const look = useMemo(() => parseLook(saved), [saved]);
  const change = useCallback((part: Partial<Look>) => {
    const next = { ...parseLook(current()), ...part };
    document.cookie = lookCookie(next, window.location.protocol === 'https:');
    unsaved = savedLook(document.cookie) === lookText(next) ? null : lookText(next);
    listeners.forEach((tell) => tell());
  }, []);
  return [look, change];
}
