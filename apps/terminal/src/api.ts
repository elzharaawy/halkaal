import type {
  Floor,
  Order,
  PairedDevice,
  Payment,
  PosMenu,
  Receipt,
  PrintQueued,
  StaffListItem,
  RefundRequest,
  StaffToken,
  TakePayment,
  Approval,
  CountResult,
  DrawerCount,
  Shift,
  ShiftReport,
} from '@tably/domain';
import { createRelayLink } from '@tably/ui';

/**
 * Relative URLs: served by a venue Relay, the POS talks to the Relay (which keeps working without
 * internet); otherwise to the cloud API (Vite proxies /api in development).
 */
const BASE = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`;

/** On a Relay, and can it be reached? (A tablet that cannot reach its Relay stops taking changes.) */
export const relayLink = createRelayLink(BASE, 'tably.onRelay');
const DEVICE_KEY = 'tably.deviceToken';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const deviceToken = {
  get: (): string | null =>
    localStorage.getItem(DEVICE_KEY) ??
    // Development convenience: the seeded demo terminal. Never compiled into production builds.
    (import.meta.env.DEV ? 'dev-terminal-token' : null),
  set: (token: string) => localStorage.setItem(DEVICE_KEY, token),
  clear: () => localStorage.removeItem(DEVICE_KEY),
};

let staffToken: string | null = null;
let onUnauthorised: () => void = () => {};
export const session = {
  set: (token: string | null) => (staffToken = token),
  onUnauthorised: (fn: () => void) => (onUnauthorised = fn),
};

interface Init {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  as?: 'staff' | 'device' | 'none';
  signal?: AbortSignal;
}

/** How long to wait before sending a change again after its answer was lost. */
const RETRY_MS = 500;

async function request<T>(path: string, { method = 'GET', body, as = 'staff', signal }: Init = {}) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (as === 'staff' && staffToken) headers.authorization = `Bearer ${staffToken}`;
  // The tablet's own token goes with every call: a Relay checks it on reads too (plan §12).
  if (as !== 'none') headers['x-device-token'] = deviceToken.get() ?? '';
  // Every change carries a command id: the Relay answers a repeat with the first result (plan §8.8).
  if (method !== 'GET') headers['x-command-id'] = crypto.randomUUID();
  const send = () =>
    fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  let res: Response;
  try {
    res = await send().catch(async (error: unknown) => {
      // The answer may be lost after the change was made: on a Relay, send it once more with the same id.
      // (The cloud does not keep command ids, so a change sent there is never repeated.)
      if (signal?.aborted || method === 'GET' || !relayLink.get().onRelay) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      return send();
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    relayLink.report(false);
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check the connection.');
  }
  relayLink.report(true, res.status === 503);
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)
      ?.error;
    if (res.status === 401 && as === 'staff') onUnauthorised();
    throw new ApiError(res.status, e?.code ?? 'ERROR', e?.message ?? res.statusText, e?.details);
  }
  return json as T;
}

export const api = {
  pair: (code: string) =>
    request<PairedDevice>('/devices/pair', { method: 'POST', body: { code }, as: 'none' }),
  device: () => request<PairedDevice['device']>('/terminal/device', { as: 'device' }),
  staff: () => request<{ staff: StaffListItem[] }>('/terminal/staff', { as: 'device' }),
  pinLogin: (membershipId: string, pin: string) =>
    request<StaffToken>('/auth/pin-login', {
      method: 'POST',
      body: { membershipId, pin },
      as: 'device',
    }),
  menu: (locationId: string) => request<PosMenu>(`/locations/${locationId}/menu`),
  floor: (locationId: string, signal?: AbortSignal) =>
    request<Floor>(`/locations/${locationId}/floor`, { signal }),
  openOrder: (body: {
    locationId: string;
    type: 'dine_in' | 'takeaway';
    tableId?: string | null;
    covers: number;
  }) => request<Order>('/orders', { method: 'POST', body }),
  order: (id: string) => request<Order>(`/orders/${id}`),
  updateOrder: (id: string, body: { version: number; covers?: number; note?: string | null }) =>
    request<Order>(`/orders/${id}`, { method: 'PATCH', body }),
  addLine: (
    id: string,
    body: {
      version: number;
      menuItemId: string;
      quantity: number;
      modifierOptionIds: string[];
      seat: number | null;
      course: number;
      note?: string | null;
    },
  ) => request<Order>(`/orders/${id}/lines`, { method: 'POST', body }),
  updateLine: (
    id: string,
    lineId: string,
    body: {
      version: number;
      quantity?: number;
      seat?: number | null;
      course?: number;
      note?: string | null;
    },
  ) => request<Order>(`/orders/${id}/lines/${lineId}`, { method: 'PATCH', body }),
  removeLine: (id: string, lineId: string, version: number, reason?: string) =>
    request<Order>(
      `/orders/${id}/lines/${lineId}?version=${version}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`,
      { method: 'DELETE' },
    ),
  send: (id: string, version: number) =>
    request<{ order: Order; ticketIds: string[] }>(`/orders/${id}/send`, {
      method: 'POST',
      body: { version },
    }),
  cancel: (id: string, version: number) =>
    request<Order>(`/orders/${id}/cancel`, { method: 'POST', body: { version } }),
  pay: (id: string, body: TakePayment) =>
    request<{ order: Order; payment: Payment }>(`/orders/${id}/payments`, {
      method: 'POST',
      body,
    }),
  receipt: (id: string) => request<Receipt>(`/orders/${id}/receipt`),
  /** On a Relay: the bill to the venue's receipt printer (409 NO_RECEIPT_PRINTER when there is none). */
  printReceipt: (id: string) =>
    request<PrintQueued>(`/orders/${id}/receipt/print`, { method: 'POST', body: {} }),
  voidLine: (
    id: string,
    lineId: string,
    body: { version: number; reason: string; approval?: Approval },
  ) => request<Order>(`/orders/${id}/lines/${lineId}/void`, { method: 'POST', body }),
  refund: (id: string, body: RefundRequest) =>
    request<{ order: Order; refund: Payment }>(`/orders/${id}/refunds`, {
      method: 'POST',
      body,
    }),
  currentShift: (locationId: string) =>
    request<{ shift: Shift | null }>(`/locations/${locationId}/shift`),
  openShift: (locationId: string, openingFloatMinor: number) =>
    request<Shift>(`/locations/${locationId}/shifts`, {
      method: 'POST',
      body: { openingFloatMinor },
    }),
  cashMovement: (
    shiftId: string,
    body: { kind: 'in' | 'out'; amountMinor: number; reason: string; approval?: Approval },
  ) => request<Shift>(`/shifts/${shiftId}/cash`, { method: 'POST', body }),
  shift: (shiftId: string) => request<Shift>(`/shifts/${shiftId}`),
  /** Blind count: saved by the API; a recount needs a manager (`approval`). */
  countShift: (shiftId: string, count: DrawerCount, approval?: Approval) =>
    request<CountResult>(`/shifts/${shiftId}/count`, {
      method: 'POST',
      body: { count, approval },
    }),
  /** Close with the submitted count. */
  closeShift: (shiftId: string, approval?: Approval) =>
    request<{ shift: Shift; report: ShiftReport }>(`/shifts/${shiftId}/close`, {
      method: 'POST',
      body: { approval },
    }),
  shiftReport: (shiftId: string) => request<ShiftReport>(`/shifts/${shiftId}/report`),
  closedOrders: (locationId: string) =>
    request<{ day: string; orders: Order[] }>(`/locations/${locationId}/orders`),
};

/** Claims of a staff access token (read only for UI decisions; the API enforces everything). */
export function tokenClaims(token: string): { perms: string[]; lid: string | null } {
  try {
    const payload = token.split('.')[1] ?? '';
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      perms?: string[];
      lid?: string | null;
    };
    return { perms: json.perms ?? [], lid: json.lid ?? null };
  } catch {
    return { perms: [], lid: null };
  }
}
