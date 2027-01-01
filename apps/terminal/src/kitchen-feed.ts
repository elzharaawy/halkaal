import {
  SERVE_LATE_MINUTES,
  SERVE_WARN_MINUTES,
  type KitchenAlertBill,
  type KitchenAlerts,
  type Order,
  orderPlace,
} from '@tably/domain';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { chime, ONLINE_POLL_MS, ONLINE_REMIND_MS } from './online-feed';

/*
 * What the kitchen has for the waiter (docs/phase-10-plan.md, part 4): food that is ready and not served, and what it says
 * it cannot make. The server lists every bill; whose alert it is, and when it sounds, is worked out here.
 */

/** Ready food turns amber after 5 minutes and red after 10. A question of the kitchen has no colour of its own. */
export type Wait = 'fresh' | 'warn' | 'late';

export const waitOf = (readyAt: string, now: number): Wait => {
  const minutes = (now - Date.parse(readyAt)) / 60_000;
  return minutes >= SERVE_LATE_MINUTES ? 'late' : minutes >= SERVE_WARN_MINUTES ? 'warn' : 'fresh';
};
const WAITS: readonly Wait[] = ['fresh', 'warn', 'late'];
const longest = (waits: readonly Wait[]): Wait =>
  WAITS[Math.max(0, ...waits.map((w) => WAITS.indexOf(w)))]!;

export interface ReadyItem {
  /** The item and the moment it became ready: recalled and ready again is another alert. */
  key: string;
  lineId: string;
  name: string;
  quantity: number;
  readyAt: string;
  wait: Wait;
}
export interface BillAlert {
  orderId: string;
  /** "Table 7", "Takeaway #14". */
  place: string;
  /** Paid already: it cannot be changed, only served or refunded. */
  paid: boolean;
  ready: ReadyItem[];
  asks: KitchenAlertBill['asks'];
  /** Of its ready food. */
  wait: Wait;
}
/** How a bill is marked on the floor plan, for everybody. */
export interface FloorMark {
  ready: number;
  asks: number;
  wait: Wait;
}

const placeOf = (b: KitchenAlertBill) =>
  b.tableName
    ? `Table ${b.tableName}`
    : `${b.online ? 'Online order' : orderPlace({ type: b.orderType, tableName: null })} #${b.orderNumber}`;

const count = (items: readonly { quantity: number }[]) => items.reduce((n, i) => n + i.quantity, 0);

/** "2× Margherita, 1× Burger". */
export const itemsText = (items: readonly { quantity: number; name: string }[]): string =>
  items.map((i) => `${i.quantity}× ${i.name}`).join(', ');

/**
 * The alerts of whoever is signed in: their own tables, and every order without one. Food that was ready before they signed
 * in is left out (the floor marks it); a question of the kitchen is not, because it waits for an answer.
 */
export function alertsFor(data: KitchenAlerts, me: string, now: number): BillAlert[] {
  const since = Date.parse(data.signedInAt);
  return data.bills
    .filter((b) => !b.tableId || !b.serverMembershipId || b.serverMembershipId === me)
    .map((b) => {
      const ready = b.ready
        .filter((r) => Date.parse(r.readyAt) >= since)
        .map((r) => ({ ...r, key: `${r.lineId}:${r.readyAt}`, wait: waitOf(r.readyAt, now) }));
      return {
        orderId: b.orderId,
        place: placeOf(b),
        paid: b.status === 'paid',
        ready,
        asks: b.asks,
        wait: longest(ready.map((r) => r.wait)),
      };
    })
    .filter((b) => b.ready.length + b.asks.length > 0);
}

export const floorMarks = (data: KitchenAlerts, now: number): ReadonlyMap<string, FloorMark> =>
  new Map(
    data.bills.map((b) => [
      b.orderId,
      {
        ready: count(b.ready),
        asks: b.asks.length,
        wait: longest(b.ready.map((r) => waitOf(r.readyAt, now))),
      },
    ]),
  );

/**
 * What the chime sounds for once. Food goes by its name and moment, not its line: cut in two on its way to another table it
 * is still the same food.
 */
export const soundsOf = (alerts: readonly BillAlert[]): string[] =>
  alerts.flatMap((b) => [
    ...b.ready.map((r) => `${r.readyAt}:${r.name}`),
    ...b.asks.map((a) => a.ask.id),
  ]);

/** Red food that nobody served or silenced: the chime sounds again. */
export const stillCalling = (
  alerts: readonly BillAlert[],
  silenced: ReadonlySet<string>,
): boolean => alerts.some((b) => b.ready.some((r) => r.wait === 'late' && !silenced.has(r.key)));

/** The kitchen's side of a bill, onto the copy on the screen: never its version, or a change made meanwhile would be lost. */
export function withKitchen(mine: Order, now: Order): Order {
  if (mine.id !== now.id) return mine;
  const fresh = new Map(now.lines.map((l) => [l.id, l.kitchen]));
  return {
    ...mine,
    lines: mine.lines.map((l) => (fresh.has(l.id) ? { ...l, kitchen: fresh.get(l.id) } : l)),
  };
}

/** "6 min": whole minutes gone, so that it says 5 when it turns amber. */
export const waitedText = (readyAt: string, now: number): string =>
  `${Math.max(0, Math.floor((now - Date.parse(readyAt)) / 60_000))} min`;

/** Behind a void's reason: " · approved by Ana Costa", " · asked by the kitchen (Grill screen)". */
export const approvalText = (v: {
  approvedByName?: string | null;
  askedByName?: string | null;
}): string =>
  v.askedByName
    ? ` · asked by the kitchen (${v.askedByName})`
    : v.approvedByName
      ? ` · approved by ${v.approvedByName}`
      : '';

export interface KitchenFeed {
  alerts: readonly BillAlert[];
  marks: ReadonlyMap<string, FloorMark>;
  /** Null: nothing prints for the kitchen here. */
  failedPrints: number | null;
  /** The server's clock at its last answer. */
  now: number;
  silenced: ReadonlySet<string>;
  silence: (keys: readonly string[]) => void;
  reload: () => Promise<void>;
}
const quiet: KitchenFeed = {
  alerts: [],
  marks: new Map(),
  failedPrints: null,
  now: 0,
  silenced: new Set(),
  silence: () => {},
  reload: async () => {},
};
export const KitchenContext = createContext<{
  feed: KitchenFeed;
  /** An alert was tapped: its bill, or for a paid one what can still be done. */
  open: (alert: BillAlert) => void;
  openAll: () => void;
  /** The list is on the screen: the bars are not needed. */
  showing: boolean;
}>({ feed: quiet, open: () => {}, openAll: () => {}, showing: false });
export const useKitchen = () => useContext(KitchenContext);

/**
 * Asked every 5 s while somebody is signed in. Cut off (`reachable` false), what was last known stays and nothing sounds. An
 * older Relay does not know the question: nothing shows.
 */
export function useKitchenFeed(
  locationId: string | null,
  me: string | null,
  reachable: boolean,
): KitchenFeed {
  const [data, setData] = useState<{ for: string; answer: KitchenAlerts } | null>(null);
  const [silenced, setSilenced] = useState<ReadonlySet<string>>(new Set());
  const heard = useRef<{ for: string; sounds: Set<string> } | null>(null);
  const calling = useRef<readonly BillAlert[]>([]);
  const muted = useRef(silenced);

  const reload = useCallback(async () => {
    if (!locationId || !me || !reachable) return;
    try {
      const answer = await api.kitchenAlerts(locationId);
      // Somebody else at this till, or the same person again, starts with nothing heard.
      const session = `${me}:${answer.signedInAt}`;
      if (heard.current?.for !== session) heard.current = { for: session, sounds: new Set() };
      const { sounds } = heard.current;
      const alerts = alertsFor(answer, me, Date.parse(answer.now));
      const fresh = soundsOf(alerts).filter((s) => !sounds.has(s));
      for (const s of fresh) sounds.add(s);
      if (fresh.length > 0) chime();
      calling.current = alerts;
      setData({ for: me, answer });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
        calling.current = [];
        setData(null);
      }
    }
  }, [locationId, me, reachable]);

  useEffect(() => {
    if (!locationId || !me || !reachable) return;
    const first = setTimeout(() => void reload(), 0);
    const poll = setInterval(() => void reload(), ONLINE_POLL_MS);
    const remind = setInterval(() => {
      if (stillCalling(calling.current, muted.current)) chime();
    }, ONLINE_REMIND_MS);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      clearInterval(remind);
    };
  }, [locationId, me, reachable, reload]);

  const silence = useCallback((keys: readonly string[]) => {
    muted.current = new Set([...muted.current, ...keys]);
    setSilenced(muted.current);
  }, []);

  // What was asked for somebody else is not theirs.
  const answer = data && data.for === me ? data.answer : null;
  const now = answer ? Date.parse(answer.now) : 0;
  return {
    alerts: answer && me ? alertsFor(answer, me, now) : quiet.alerts,
    marks: answer ? floorMarks(answer, now) : quiet.marks,
    failedPrints: answer?.failedPrints ?? null,
    now,
    silenced,
    silence,
    reload,
  };
}
