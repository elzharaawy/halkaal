import type { OnlineOrder, OnlineOrdersList } from '@tably/domain';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

/** How often the terminal asks for online orders while someone is signed in. */
export const ONLINE_POLL_MS = 5_000;
/** While an order waits, the chime sounds again this often, so nobody misses it. */
export const ONLINE_REMIND_MS = 30_000;

/** Waiting orders this terminal has not chimed for yet, oldest first. */
export function arrivals(seen: ReadonlySet<string>, orders: readonly OnlineOrder[]): OnlineOrder[] {
  return orders
    .filter((o) => o.status === 'pending' && !seen.has(o.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** Waiting orders, the one expiring first on top. */
export const waiting = (orders: readonly OnlineOrder[]) =>
  orders.filter((o) => o.status === 'pending').sort((a, b) => (a.expiresAt < b.expiresAt ? -1 : 1));

/** Accepted and still to be paid at the till (or marked not collected). */
export const toCollect = (orders: readonly OnlineOrder[]) =>
  orders
    .filter((o) => o.status === 'accepted' && !o.paid)
    .sort((a, b) => (a.pickupAt < b.pickupAt ? -1 : 1));

/** "4:05" left to accept; "0:00" once past. */
export function timeLeft(expiresAt: string, now: number): string {
  const s = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A short two-tone chime made in the browser (no sound file to load). Silently does nothing where audio is off. */
let audio: AudioContext | null = null;
export function chime() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const t = audio.currentTime;
    [880, 1320, 880, 1320].forEach((freq, i) => {
      const start = t + i * 0.18;
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
      osc.connect(gain).connect(audio!.destination);
      osc.start(start);
      osc.stop(start + 0.32);
    });
  } catch {
    // no audio on this device: the alert bar still shows
  }
}

export interface OnlineFeed {
  /** Null until the first answer, and where online orders are not served. */
  list: OnlineOrdersList | null;
  /** The newest order that arrived while this terminal was watching (for the alert's text). */
  latest: OnlineOrder | null;
  reload: () => Promise<void>;
  setList: (list: OnlineOrdersList) => void;
}

export const OnlineContext = createContext<{
  feed: OnlineFeed;
  open: () => void;
  showing: boolean;
}>({
  feed: { list: null, latest: null, reload: async () => {}, setList: () => {} },
  open: () => {},
  showing: false,
});
export const useOnlineOrders = () => useContext(OnlineContext);

/**
 * Online orders for the signed-in terminal: polled every 5 s, a chime for each new order and again every 30 s while
 * one waits. A location without online orders (or a server that does not serve them) answers nothing and stays quiet.
 */
export function useOnlineFeed(locationId: string | null, enabled: boolean): OnlineFeed {
  const [list, setList] = useState<OnlineOrdersList | null>(null);
  const [latest, setLatest] = useState<OnlineOrder | null>(null);
  const seen = useRef(new Set<string>());
  const hasWaiting = useRef(false);

  const reload = useCallback(async () => {
    if (!locationId || !enabled) return;
    try {
      const next = await api.onlineOrders(locationId);
      const fresh = arrivals(seen.current, next.orders);
      for (const o of next.orders) seen.current.add(o.id);
      if (fresh.length > 0) {
        setLatest(fresh.at(-1)!);
        chime();
      }
      hasWaiting.current = next.orders.some((o) => o.status === 'pending');
      setList(next);
    } catch (e) {
      // 403 / 404: not on this location (or not on this server yet); a network error: next time
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setList(null);
    }
  }, [locationId, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(() => void reload(), 0);
    const poll = setInterval(() => void reload(), ONLINE_POLL_MS);
    const remind = setInterval(() => {
      if (hasWaiting.current) chime();
    }, ONLINE_REMIND_MS);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      clearInterval(remind);
    };
  }, [enabled, reload]);

  return { list: enabled ? list : null, latest, reload, setList };
}
