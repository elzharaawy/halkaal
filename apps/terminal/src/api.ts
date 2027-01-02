import type {
  ApprovalAlert,
  CashierScreen,
  CheckPayment,
  Delivery,
  HeldBills,
  FailedPrint,
  Floor,
  GiveDiscount,
  HandOver,
  KitchenAlerts,
  MergeOrder,
  MoveItems,
  MoveOrder,
  Unlocked,
  Order,
  PairedDevice,
  Payment,
  PaymentCheckState,
  PaymentsToCheck,
  PlaceOrderInput,
  PosCustomers,
  PosMenu,
  Receipt,
  PrintQueued,
  ReprintResult,
  StaffListItem,
  CashMovementInput,
  CompRequest,
  DrawerExpenseCategory,
  RefundRequest,
  RetriedPrints,
  ServeItems,
  StaffToken,
  TableRequest,
  TableRequestsList,
  TakePayment,
  TillCustomer,
  TillCustomerInput,
  Approval,
  CountResult,
  DrawerCount,
  Shift,
  ShiftReport,
  ClockState,
  MyLeave,
  MyLeaveRequest,
  NotCollectedResult,
  OnlineOrder,
  OnlineOrdersList,
} from '@tably/domain';
import { newId } from '@tably/domain';
import { createRelayLink, unpairedBy, type Unpaired } from '@tably/ui';

/**
 * Relative URLs: served by a venue Relay, the POS talks to the Relay (which keeps working without
 * internet); otherwise to the cloud API (Vite proxies /api in development).
 */
const BASE = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`;

/** On a Relay, and can it be reached? (A tablet that cannot reach its Relay stops taking changes.) */
export const relayLink = createRelayLink(BASE, 'tably.onRelay');
const DEVICE_KEY = 'tably.deviceToken';
const UNPAIRED_KEY = 'tably.unpaired';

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

let onLost: (why: Unpaired) => void = () => {};
export const deviceToken = {
  get: (): string | null =>
    localStorage.getItem(DEVICE_KEY) ??
    // Development convenience: the seeded demo terminal. Never compiled into production builds.
    (import.meta.env.DEV ? 'dev-terminal-token' : null),
  set: (token: string) => {
    localStorage.setItem(DEVICE_KEY, token);
    localStorage.removeItem(UNPAIRED_KEY);
  },
  clear: (why?: Unpaired) => {
    localStorage.removeItem(DEVICE_KEY);
    if (why) localStorage.setItem(UNPAIRED_KEY, why);
  },
  /** Why it has no pairing any more: the pairing screen says it until it has a new one, also after a reload. */
  unpaired: () => localStorage.getItem(UNPAIRED_KEY) as Unpaired | null,
  /** Called when the Relay or the cloud does not let this tablet in any more, whatever it asked. */
  onLost: (fn: (why: Unpaired) => void) => (onLost = fn),
};

let staffToken: string | null = null;
const sessionListeners = new Set<(token: string | null) => void>();
let onUnauthorised: () => void = () => {};
export const session = {
  set: (token: string | null) => {
    staffToken = token;
    for (const l of sessionListeners) l(token);
  },
  get: () => staffToken,
  /** Called when someone signs in or the terminal locks (a queued change waits for a sign-in). */
  onChange: (fn: (token: string | null) => void) => {
    sessionListeners.add(fn);
    return () => sessionListeners.delete(fn);
  },
  onUnauthorised: (fn: () => void) => (onUnauthorised = fn),
};

interface Init {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  as?: 'staff' | 'device' | 'none';
  signal?: AbortSignal;
  /** The id of this change; made here unless the caller keeps one (a queued change is sent with its own). */
  commandId?: string;
  /** A staff token other than the signed-in one (a queued change goes with the token it was made under). */
  token?: string | null;
  /** When a change queued offline was made (tablet clock): sent with the tablet's clock now, so the Relay can correct it. */
  occurredAt?: string;
  /** A 401 is the caller's to handle: it does not sign the terminal out. */
  quiet?: boolean;
}

/** How long to wait before sending a change again after its answer was lost. */
const RETRY_MS = 500;

export async function request<T>(
  path: string,
  { method = 'GET', body, as = 'staff', signal, commandId, token, quiet, occurredAt }: Init = {},
) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const bearer = token !== undefined ? token : staffToken;
  if (as === 'staff' && bearer) headers.authorization = `Bearer ${bearer}`;
  // The tablet's own token goes with every call: a Relay checks it on reads too (plan §12).
  if (as !== 'none') headers['x-device-token'] = deviceToken.get() ?? '';
  // Every change carries a command id: the Relay answers a repeat with the first result (plan §8.8).
  // newId, not crypto.randomUUID: that exists only on HTTPS or localhost (a Relay in development is plain HTTP).
  if (method !== 'GET') headers['x-command-id'] = commandId ?? newId();
  if (occurredAt) headers['x-occurred-at'] = occurredAt;
  const send = () => {
    // The tablet's clock at the moment of sending, fresh on a retry too.
    if (occurredAt) headers['x-tablet-time'] = new Date().toISOString();
    return fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  };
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
    relayLink.report(null);
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check the connection.');
  }
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  relayLink.report(res.status, (json as { error?: { code?: string } } | null)?.error?.code);
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)
      ?.error;
    const lost = as === 'none' ? null : unpairedBy(res.status, e?.code);
    // Only about the pairing it has now: not a late answer to the one before, nor to a request sent with none.
    if (lost) {
      const asked = headers['x-device-token'];
      if (asked && asked === deviceToken.get()) onLost(lost);
    } else if (res.status === 401 && as === 'staff' && !quiet) onUnauthorised();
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
  /** The signed-in person's own leave, with their rota on the days given. */
  leave: (days?: { startsOn: string; endsOn: string }) =>
    request<MyLeave>(`/terminal/leave${days ? `?${new URLSearchParams(days)}` : ''}`),
  askForLeave: (body: MyLeaveRequest) =>
    request<MyLeave>('/terminal/leave-requests', { method: 'POST', body, commandId: body.id }),
  /** The signed-in person's clock (phase 6 slice 2). */
  clock: () => request<ClockState>('/terminal/clock'),
  clockIn: (body: { jobRoleId: string | null; id?: string }, commandId?: string) =>
    request<ClockState>('/terminal/clock-in', { method: 'POST', body, commandId }),
  clockOut: (commandId?: string) =>
    request<ClockState>('/terminal/clock-out', { method: 'POST', body: {}, commandId }),
  breakStart: (commandId?: string) =>
    request<ClockState>('/terminal/break-start', { method: 'POST', body: {}, commandId }),
  breakEnd: (commandId?: string) =>
    request<ClockState>('/terminal/break-end', { method: 'POST', body: {}, commandId }),
  floor: (locationId: string, signal?: AbortSignal) =>
    request<Floor>(`/locations/${locationId}/floor`, { signal }),
  /** `id`: made by the tablet (a Relay keeps it; the cloud makes its own). */
  openOrder: (
    body: {
      id?: string;
      locationId: string;
      type: 'dine_in' | 'takeaway';
      tableId?: string | null;
      covers: number;
    },
    commandId?: string,
  ) => request<Order>('/orders', { method: 'POST', body, commandId }),
  /** A whole new order in one go; sent twice it is placed once. */
  placeOrder: (body: PlaceOrderInput, commandId?: string) =>
    request<Order>('/orders/place', { method: 'POST', body, commandId }),
  order: (id: string) => request<Order>(`/orders/${id}`),
  updateOrder: (
    id: string,
    body: {
      version?: number;
      covers?: number;
      note?: string | null;
      billRequested?: boolean;
      customerId?: string | null;
      delivery?: Delivery;
      /** Being split on this tablet: nothing is moved off or onto the bill meanwhile. */
      split?: boolean;
    },
    commandId?: string,
  ) => request<Order>(`/orders/${id}`, { method: 'PATCH', body, commandId }),
  addLine: (
    id: string,
    body: {
      lineId?: string;
      version: number;
      menuItemId: string;
      quantity: number;
      modifierOptionIds: string[];
      seat: number | null;
      course: number;
      note?: string | null;
    },
    commandId?: string,
  ) => request<Order>(`/orders/${id}/lines`, { method: 'POST', body, commandId }),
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
    commandId?: string,
  ) => request<Order>(`/orders/${id}/lines/${lineId}`, { method: 'PATCH', body, commandId }),
  removeLine: (id: string, lineId: string, version: number, reason?: string, commandId?: string) =>
    request<Order>(
      `/orders/${id}/lines/${lineId}?version=${version}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`,
      { method: 'DELETE', commandId },
    ),
  send: (id: string, version: number, commandId?: string) =>
    request<{ order: Order; ticketIds: string[] }>(`/orders/${id}/send`, {
      method: 'POST',
      body: { version },
      commandId,
    }),
  cancel: (id: string, version: number, commandId?: string) =>
    request<Order>(`/orders/${id}/cancel`, { method: 'POST', body: { version }, commandId }),
  /** The venue's customers by name or phone; `credit`: only those with an account. */
  customers: (locationId: string, q: string, credit: boolean) =>
    request<PosCustomers>(
      `/locations/${locationId}/customers?q=${encodeURIComponent(q)}&credit=${credit}`,
    ),
  /** Somebody new, with a name and phone number they agreed to give (never an account: HQ opens those). */
  addCustomer: (locationId: string, body: TillCustomerInput) =>
    request<TillCustomer>(`/locations/${locationId}/customers`, { method: 'POST', body }),
  pay: (id: string, body: TakePayment) =>
    request<{ order: Order; payment: Payment }>(`/orders/${id}/payments`, {
      method: 'POST',
      body,
    }),
  receipt: (id: string) => request<Receipt>(`/orders/${id}/receipt`),
  /**
   * Before the browser prints: the bill keeps the second currency's rate it is printed with, and says COPY when it is not
   * the first print of a paid receipt. `printId` stays the same when one print is asked for again.
   */
  receiptPrinting: (id: string, printId: string) =>
    request<Receipt>(`/orders/${id}/receipt/printing`, { method: 'POST', body: { printId } }),
  /** On a Relay: the bill to the venue's receipt printer (409 NO_RECEIPT_PRINTER when there is none). */
  printReceipt: (id: string, printId: string) =>
    request<PrintQueued>(`/orders/${id}/receipt/print`, { method: 'POST', body: { printId } }),
  // Tables and waiters. `id` in the body is the action's own: sent again, it is done once.
  moveTable: (id: string, body: MoveOrder) =>
    request<Order>(`/orders/${id}/move`, { method: 'POST', body }),
  /** Everything on this bill onto another; answers that one. */
  mergeOrder: (id: string, body: MergeOrder) =>
    request<Order>(`/orders/${id}/merge`, { method: 'POST', body }),
  moveItems: (id: string, body: MoveItems) =>
    request<{ from: Order; to: Order }>(`/orders/${id}/move-items`, { method: 'POST', body }),
  handOver: (id: string, body: HandOver) =>
    request<Order>(`/orders/${id}/hand-over`, { method: 'POST', body }),
  /** A manager's PIN opens another waiter's bill for whoever is signed in. */
  unlock: (id: string, { membershipId, pin }: Approval) =>
    request<Unlocked>(`/orders/${id}/unlock`, {
      method: 'POST',
      body: { approval: { membershipId, pin } },
    }),
  /** On a Relay: a kitchen ticket again, marked. Changes nothing on the order. */
  reprint: (id: string, ticketId: string, reason: string, commandId: string) =>
    request<ReprintResult>(`/orders/${id}/tickets/${ticketId}/reprint`, {
      method: 'POST',
      body: { reason },
      commandId,
    }),
  // Kitchen and waiter. None of these change the bill but the void.
  kitchenAlerts: (locationId: string) =>
    request<KitchenAlerts>(`/locations/${locationId}/kitchen-alerts`),
  /** Brought to the table, or not after all. Without `lineIds`: everything that is ready. */
  serve: (id: string, body: ServeItems) =>
    request<Order>(`/orders/${id}/served`, { method: 'POST', body }),
  /** The kitchen says it cannot make it; the guest waits for it all the same. */
  keep: (id: string, lineId: string, askId: string) =>
    request<Order>(`/orders/${id}/lines/${lineId}/keep`, { method: 'POST', body: { askId } }),
  /** On a Relay: bills nobody can change now, since its PC was paired again. */
  heldBills: (locationId: string) => request<HeldBills>(`/locations/${locationId}/held-bills`),
  /** On a Relay: today's kitchen tickets and receipts that no printer brought out. */
  failedPrints: (locationId: string) =>
    request<{ prints: FailedPrint[] }>(`/locations/${locationId}/failed-prints`),
  retryPrints: (locationId: string, ids: string[]) =>
    request<RetriedPrints>(`/locations/${locationId}/failed-prints/retry`, {
      method: 'POST',
      body: { ids },
    }),
  /** `askId`: the kitchen's open request, which gives the reason and stands in for a manager's PIN. */
  voidLine: (
    id: string,
    lineId: string,
    body: { version: number; reason?: string; approval?: Approval; askId?: string },
  ) => request<Order>(`/orders/${id}/lines/${lineId}/void`, { method: 'POST', body }),
  /** Give items (or, with no `lines`, the whole bill) free. */
  comp: (id: string, body: CompRequest, commandId?: string) =>
    request<Order>(`/orders/${id}/comps`, { method: 'POST', body, commandId }),
  uncomp: (id: string, lineId: string, version: number, commandId?: string) =>
    request<Order>(`/orders/${id}/lines/${lineId}/uncomp`, {
      method: 'POST',
      body: { version },
      commandId,
    }),
  discount: (id: string, body: GiveDiscount, commandId?: string) =>
    request<Order>(`/orders/${id}/discount`, { method: 'POST', body, commandId }),
  undiscount: (id: string, lineId: string | null, version: number, commandId?: string) =>
    request<Order>(`/orders/${id}/discount/remove`, {
      method: 'POST',
      body: { version, lineId },
      commandId,
    }),
  /** Close a bill with nothing left to pay. */
  closeFree: (id: string, version: number, commandId?: string) =>
    request<Order>(`/orders/${id}/close`, { method: 'POST', body: { version }, commandId }),
  refund: (id: string, body: RefundRequest) =>
    request<{ order: Order; refunds: Payment[] }>(`/orders/${id}/refunds`, {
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
  cashMovement: (shiftId: string, body: CashMovementInput, commandId?: string) =>
    request<Shift>(`/shifts/${shiftId}/cash`, { method: 'POST', body, commandId }),
  /** What cash out of the drawer can be spent on (the business's expense accounts). */
  expenseCategories: (locationId: string) =>
    request<{ categories: DrawerExpenseCategory[] }>(`/locations/${locationId}/expense-categories`),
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
  /** The cashier screen; its totals are only in the answer when asked for. */
  cashier: (locationId: string, totals: boolean) =>
    request<CashierScreen>(`/locations/${locationId}/cashier${totals ? '?totals=1' : ''}`),
  paymentsToCheck: (locationId: string) =>
    request<PaymentsToCheck>(`/locations/${locationId}/payments-to-check`),
  checkPayment: (id: string, body: CheckPayment) =>
    request<{ check: PaymentCheckState }>(`/payments/${id}/check`, { method: 'POST', body }),
  /** Online orders (pay at pickup): waiting ones and the last day's. */
  /** Refused offline PINs no manager has seen yet (a Relay only). */
  approvalAlerts: (locationId: string) =>
    request<{ alerts: ApprovalAlert[] }>(`/locations/${locationId}/approval-alerts`),
  alertSeen: (id: string, approval?: Approval) =>
    request<{ seen: boolean }>(`/approval-alerts/${id}/seen`, {
      method: 'POST',
      body: { approval },
    }),
  tableRequests: (locationId: string) =>
    request<TableRequestsList>(`/locations/${locationId}/table-requests`),
  acceptTable: (id: string, covers: number) =>
    request<{ request: TableRequest; order: Order }>(`/table-requests/${id}/accept`, {
      method: 'POST',
      body: { covers },
    }),
  rejectTable: (id: string, reason: string) =>
    request<TableRequest>(`/table-requests/${id}/reject`, { method: 'POST', body: { reason } }),
  pauseTables: (locationId: string, minutes: 0 | 15 | 30 | 60) =>
    request<TableRequestsList>(`/locations/${locationId}/table-pause`, {
      method: 'POST',
      body: { minutes },
    }),
  onlineOrders: (locationId: string, signal?: AbortSignal) =>
    request<OnlineOrdersList>(`/locations/${locationId}/online-orders`, { signal }),
  acceptOnline: (id: string) =>
    request<{ onlineOrder: OnlineOrder; order: Order }>(`/online-orders/${id}/accept`, {
      method: 'POST',
      body: {},
    }),
  rejectOnline: (id: string, reason: string) =>
    request<OnlineOrder>(`/online-orders/${id}/reject`, { method: 'POST', body: { reason } }),
  /** Accepted, never collected or paid: the order is voided and the food logged as waste. */
  notCollected: (id: string, reason: string, approval?: Approval) =>
    request<NotCollectedResult>(`/online-orders/${id}/not-collected`, {
      method: 'POST',
      body: { reason, approval },
    }),
  pauseOnline: (locationId: string, minutes: 0 | 15 | 30 | 60) =>
    request<OnlineOrdersList>(`/locations/${locationId}/online-pause`, {
      method: 'POST',
      body: { minutes },
    }),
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
