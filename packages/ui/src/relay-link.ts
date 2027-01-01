import { useSyncExternalStore } from 'react';

/** What a floor device knows about its link to the venue Relay. */
export interface RelayLinkState {
  /** The app was served by a Relay (it answered GET /venue), so all changes go through it. */
  onRelay: boolean;
  /** The Relay answers. When false on a Relay, the tablet stops taking changes. */
  reachable: boolean;
}

/** What GET /venue answers on a Relay. */
interface Venue {
  mode?: string;
  approvalKey?: string;
  features?: string[];
}

const HEARTBEAT_MS = 5_000;
/** A second look before calling the Relay down. */
const RECHECK_MS = 1_000;

/**
 * The Relay answered, but only to say that Tably's cloud is out of reach (online orders need it): the Relay itself is
 * fine, and the floor, orders and payments go on.
 */
const CLOUD_ONLY = 'CLOUD_UNREACHABLE';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Detects whether the app talks to a Relay or to the cloud API, and watches the Relay: any answer (or the 5 s
 * heartbeat) marks it reachable. A request that failed does not mark it down by itself: a browser drops what is under
 * way whenever a network card goes on or off (the venue PC's Wi-Fi, say), so the Relay is asked twice first. Remembered
 * per app in localStorage, so a reload while the Relay is down still knows it is on a Relay.
 */
export function createRelayLink(apiBase: string, storageKey: string) {
  let state: RelayLinkState = {
    onRelay: typeof localStorage !== 'undefined' && localStorage.getItem(storageKey) === '1',
    reachable: true,
  };
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const set = (next: Partial<RelayLinkState>) => {
    const merged = { ...state, ...next };
    if (merged.onRelay === state.onRelay && merged.reachable === state.reachable) return;
    state = merged;
    for (const l of listeners) l();
  };

  /** The Relay's key for sealing a manager's PIN, kept for when the Relay is out of reach. */
  const keySlot = `${storageKey}.approvalKey`;
  /** What this Relay can do (`VENUE_FEATURES`), kept for the same reason. */
  const featureSlot = `${storageKey}.features`;
  const keepVenue = (venue: Venue | null) => {
    if (venue?.mode !== 'relay') return;
    if (venue.approvalKey) localStorage.setItem(keySlot, venue.approvalKey);
    localStorage.setItem(featureSlot, (venue.features ?? []).join(','));
  };

  /** Null: nothing answered. */
  async function ping(): Promise<boolean | null> {
    try {
      const res = await fetch(`${apiBase}/venue`, { signal: AbortSignal.timeout(3_000) });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as Venue | null;
        keepVenue(body);
        return body?.mode === 'relay';
      }
      // 503: a Relay that is not ready (unpaired, or no HQ data yet) cannot take changes either.
      return false;
    } catch {
      return null;
    }
  }

  let checking: Promise<void> | null = null;
  /** Ask the Relay itself, twice when nothing answers, and believe that. */
  function check(): Promise<void> {
    checking ??= (async () => {
      let ok = await ping();
      if (ok === null) {
        await pause(RECHECK_MS);
        ok = await ping();
      }
      set({ reachable: ok ?? false });
    })().finally(() => {
      checking = null;
    });
    return checking;
  }

  function heartbeat() {
    if (timer) return;
    timer = setInterval(() => void check(), HEARTBEAT_MS);
  }

  return {
    get: () => state,
    /** Null until the Relay has answered once with its key. */
    approvalKey: (): string | null => localStorage.getItem(keySlot),
    /** The cloud can do everything; a Relay from before it knew this cannot, and needs an update. */
    can: (feature: string): boolean =>
      !state.onRelay || (localStorage.getItem(featureSlot) ?? '').split(',').includes(feature),
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Once at start-up. */
    async detect(): Promise<RelayLinkState> {
      try {
        const res = await fetch(`${apiBase}/venue`, { signal: AbortSignal.timeout(3_000) });
        const body = res.ok ? ((await res.json()) as Venue) : null;
        keepVenue(body);
        if (body?.mode === 'relay' || res.status === 503) {
          localStorage.setItem(storageKey, '1');
          set({ onRelay: true, reachable: res.ok });
        } else {
          localStorage.removeItem(storageKey);
          set({ onRelay: false, reachable: true });
        }
      } catch {
        // Nothing answered: if this tablet was on a Relay before, the Relay is down.
        set({ reachable: !state.onRelay });
      }
      if (state.onRelay) heartbeat();
      return state;
    },
    /** Called by the API client after each request: what answered (null: nothing did), and its error code. */
    report(status: number | null, code?: string) {
      if (!state.onRelay) return;
      if (status === null) void check();
      else set({ reachable: status !== 503 || code === CLOUD_ONLY });
    },
  };
}

export type RelayLink = ReturnType<typeof createRelayLink>;

export function useRelayLink(link: RelayLink): RelayLinkState {
  return useSyncExternalStore(link.subscribe, link.get, link.get);
}
