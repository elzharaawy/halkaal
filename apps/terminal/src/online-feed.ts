import type { OnlineOrder, OnlineOrdersList, TableRequest, TableRequestsList } from '@tably/domain';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

/** How often the terminal asks for online orders while someone is signed in. */
export const ONLINE_POLL_MS = 5_000;
/** While an order waits, the chime sounds again this often, so nobody misses it. */
export const ONLINE_REMIND_MS = 30_000;

/** Waiting orders this terminal has not chimed for yet, oldest first. */
export function arrivals<I extends Waits>(seen: ReadonlySet<string>, orders: readonly I[]): I[] {
  return orders
    .filter((o) => o.status === 'pending' && !seen.has(o.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** Waiting orders, the one expiring first on top. */
export const waiting = <I extends Waits>(orders: readonly I[]) =>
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

interface Waits {
  id: string;
  status: string;
  createdAt: string;
  expiresAt: string;
}
export interface Feed<L, I> {
  /** Null until the first answer, and where they are not served to this person. */
  list: L | null;
  /** The newest that arrived while this terminal was watching (for the alert's text). */
  latest: I | null;
  reload: () => Promise<void>;
  setList: (list: L) => void;
}
export type OnlineFeed = Feed<OnlineOrdersList, OnlineOrder>;
export type TableFeed = Feed<TableRequestsList, TableRequest>;

const quiet = { list: null, latest: null, reload: async () => {}, setList: () => {} };
interface FeedContext<F> {
  feed: F;
  open: () => void;
  showing: boolean;
}
export const OnlineContext = createContext<FeedContext<OnlineFeed>>({
  feed: quiet,
  open: () => {},
  showing: false,
});
export const useOnlineOrders = () => useContext(OnlineContext);
export const TableContext = createContext<FeedContext<TableFeed>>({
  feed: quiet,
  open: () => {},
  showing: false,
});
export const useTableOrders = () => useContext(TableContext);

/**
 * What guests sent, for the signed-in terminal: polled every 5 s, a chime for each new one and again every 30 s while one
 * waits. A location without them (or a person who may not answer them) gets nothing and stays quiet.
 */
function useFeed<L, I extends Waits>(
  locationId: string | null,
  enabled: boolean,
  load: (locationId: string) => Promise<L>,
  itemsOf: (list: L) => readonly I[],
): Feed<L, I> {
  const [list, setList] = useState<L | null>(null);
  const [latest, setLatest] = useState<I | null>(null);
  const seen = useRef(new Set<string>());
  const hasWaiting = useRef(false);

  const reload = useCallback(async () => {
    if (!locationId || !enabled) return;
    try {
      const next = await load(locationId);
      const items = itemsOf(next);
      const fresh = arrivals(seen.current, items);
      for (const o of items) seen.current.add(o.id);
      if (fresh.length > 0) {
        setLatest(fresh.at(-1)!);
        chime();
      }
      hasWaiting.current = items.some((o) => o.status === 'pending');
      setList(next);
    } catch (e) {
      // 403 / 404: not for this person or location (or not on this server yet); a network error: next time
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
        hasWaiting.current = false;
        setList(null);
      }
    }
  }, [locationId, enabled, load, itemsOf]);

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

const loadOnline = (locationId: string) => api.onlineOrders(locationId);
const ordersOf = (l: OnlineOrdersList) => l.orders;
/** Pickup orders (pay at pickup). */
export const useOnlineFeed = (locationId: string | null, enabled: boolean): OnlineFeed =>
  useFeed(locationId, enabled, loadOnline, ordersOf);

const loadTables = (locationId: string) => api.tableRequests(locationId);
const requestsOf = (l: TableRequestsList) => l.requests;
/** Orders guests sent from their tables. */
export const useTableFeed = (locationId: string | null, enabled: boolean): TableFeed =>
  useFeed(locationId, enabled, loadTables, requestsOf);
