import {
  newId,
  type KitchenBoard,
  type KitchenItem,
  type KitchenTicket,
  type PairedDevice,
} from '@tably/domain';
import { createRelayLink, type Unpaired } from '@tably/ui';
import type { KitchenServer, StationFilter } from '@tably/ui/kitchen';

/**
 * The kitchen display signs in as a paired device (no staff PIN). Phase 1 calls the cloud API
 * directly (Vite proxies /api in development); phase 2 goes through the venue Relay.
 */
const BASE = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`;
const DEVICE_KEY = 'tably.kdsDeviceToken';
const UNPAIRED_KEY = 'tably.kdsUnpaired';

/** Served by a venue Relay, and can it be reached? */
export const relayLink = createRelayLink(BASE, 'tably.kdsOnRelay');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const deviceToken = {
  get: (): string | null => {
    const stored = localStorage.getItem(DEVICE_KEY);
    // An empty value means "unpaired on purpose" (revoked), so the dev default does not come back.
    if (stored !== null) return stored || null;
    // Development convenience: the seeded demo kitchen display. Never in production builds.
    return import.meta.env.DEV ? 'dev-kds-token' : null;
  },
  set: (token: string) => {
    localStorage.setItem(DEVICE_KEY, token);
    localStorage.removeItem(UNPAIRED_KEY);
  },
  clear: (why?: Unpaired) => {
    localStorage.setItem(DEVICE_KEY, '');
    if (why) localStorage.setItem(UNPAIRED_KEY, why);
  },
  /** Why it has no pairing any more: the pairing screen says it until it has a new one, also after a reload. */
  unpaired: () => localStorage.getItem(UNPAIRED_KEY) as Unpaired | null,
};

const STATION_KEY = 'tably.kdsStation';
/** The kitchen this screen shows, kept on the screen: it is still chosen after a reload or a restart. */
export const chosenStation = {
  /** None on a new screen: it begins on the start page. */
  get: (): StationFilter | null => localStorage.getItem(STATION_KEY),
  set: (station: StationFilter) => localStorage.setItem(STATION_KEY, station),
};

async function request<T>(
  path: string,
  {
    method = 'GET',
    body,
    device = true,
  }: { method?: string; body?: unknown; device?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (device) headers['x-device-token'] = deviceToken.get() ?? '';
  // A change carries a command id, so the Relay answers a repeat with the first result (plan §8.8).
  // newId, not crypto.randomUUID: that exists only on HTTPS or localhost (a Relay in development is plain HTTP).
  if (method !== 'GET') headers['x-command-id'] = newId();
  const send = () =>
    fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  let res: Response;
  try {
    res = await send().catch(async (error: unknown) => {
      // The answer may be lost after the change was made: on a Relay, once more with the same id.
      if (method === 'GET' || !relayLink.get().onRelay) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return send();
    });
  } catch {
    relayLink.report(null);
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check the connection.');
  }
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  relayLink.report(res.status, (json as { error?: { code?: string } } | null)?.error?.code);
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? 'ERROR', e?.message ?? res.statusText);
  }
  return json as T;
}

const server: KitchenServer = {
  board: () => request<KitchenBoard>('/kds/board'),
  bump: (ticketId) =>
    request<KitchenTicket>(`/kds/tickets/${ticketId}/bump`, {
      method: 'POST',
      body: { ready: true },
    }),
  steps: (ticketId, steps) =>
    request<KitchenTicket>(`/kds/tickets/${ticketId}/steps`, { method: 'POST', body: { steps } }),
  recall: () => request<KitchenTicket>('/kds/recall', { method: 'POST' }),
  step: (ticketId, lineId, step) =>
    request<KitchenTicket>(`/kds/tickets/${ticketId}/lines/${lineId}/state`, {
      method: 'POST',
      body: step,
    }),
  cantMake: (ticketId, lineId, ask) =>
    request<KitchenTicket>(`/kds/tickets/${ticketId}/lines/${lineId}/cant-make`, {
      method: 'POST',
      body: ask,
    }),
  canMake: (ticketId, lineId, askId) =>
    request<KitchenTicket>(`/kds/tickets/${ticketId}/lines/${lineId}/cant-make/withdraw`, {
      method: 'POST',
      body: { id: askId },
    }),
  says: (error) => (error instanceof ApiError ? error.message : null),
};

export const api = {
  ...server,
  pair: (code: string) =>
    request<PairedDevice>('/devices/pair', { method: 'POST', body: { code }, device: false }),
  items: () => request<{ items: KitchenItem[] }>('/kds/items'),
  setAvailable: (itemId: string, isAvailable: boolean) =>
    request<KitchenItem>(`/kds/items/${itemId}/availability`, {
      method: 'PUT',
      body: { isAvailable },
    }),
};
