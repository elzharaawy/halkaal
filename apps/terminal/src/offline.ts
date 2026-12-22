import { newId, type ClockState, type Floor, type Order, type PosMenu } from '@tably/domain';
import { PosError } from '@tably/pos-core';
import { useSyncExternalStore } from 'react';
import { api, ApiError, relayLink, request, session } from './api';
import { localDb, type OutboxItem } from './local-db';
import { applyClock, clockAt, ClockRefused, type ClockStep, type LocalClock } from './local-clock';
import * as local from './local-order';

/**
 * The tablet keeps taking orders when its Relay cannot be reached (plan decision 2, phase 2 slice 8):
 * opening an order, adding, changing and removing new items, covers, notes, sending to the kitchen and
 * cancelling. Each change is priced and checked here with the same pos-core rules, shown at once, and kept
 * in the IndexedDB outbox under its command id. When the Relay answers again the changes go out oldest
 * first with those ids, so one that already got through (the answer was lost) is answered from the Relay's
 * memory and never applies twice. Money (payments, refunds, voids, the drawer, receipts) always needs the Relay.
 */

/** A change waiting for the Relay: the request as it will be sent, and what to call it on screen. */
export interface QueuedChange {
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** The staff token it was made under; the signed-in one is used when that has expired. */
  token: string | null;
  orderId: string;
  label: string;
  by: string | null;
  /** When it was made, by this tablet's clock: the Relay keeps it as the time of the change. */
  at: string;
}

export interface FailedChange {
  id: string;
  orderId: string;
  label: string;
  error: string;
}

export interface QueueState {
  /** Changes waiting to go. */
  pending: number;
  /** Orders with changes waiting: their copy on this tablet is newer than the Relay's. */
  orderIds: readonly string[];
  /** Changes the Relay refused (the table was taken, the item was sent from another tablet ...). */
  failed: readonly FailedChange[];
}

const KIND = 'change';
const EMPTY: QueueState = { pending: 0, orderIds: [], failed: [] };
let state: QueueState = EMPTY;
let loaded: Promise<void> | null = null;
let actor: string | null = null;
let waitingForSignIn = false;
const listeners = new Set<() => void>();

export const queue = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
export const useQueue = (): QueueState => useSyncExternalStore(queue.subscribe, queue.get);

/** Who is signed in (a change made offline is the Relay's to attribute once it arrives). */
export const setActor = (name: string | null) => {
  actor = name;
};

const changes = async (): Promise<OutboxItem[]> =>
  (await localDb.outbox.orderBy('createdAt').toArray()).filter((i) => i.kind === KIND);

export async function refreshQueue(): Promise<QueueState> {
  const items = await changes();
  const pending = items.filter((i) => i.status === 'pending');
  const next: QueueState = {
    pending: pending.length,
    orderIds: [...new Set(pending.map((i) => (i.payload as QueuedChange).orderId))],
    failed: items
      .filter((i) => i.status === 'failed')
      .map((i) => ({
        id: i.id,
        orderId: (i.payload as QueuedChange).orderId,
        label: (i.payload as QueuedChange).label,
        error: i.error ?? 'The Relay refused it',
      })),
  };
  const same =
    next.pending === state.pending &&
    next.orderIds.join() === state.orderIds.join() &&
    next.failed.map((f) => f.id).join() === state.failed.map((f) => f.id).join();
  if (!same) {
    state = next;
    for (const l of listeners) l();
  }
  return state;
}

const ready = () => (loaded ??= refreshQueue().then(() => undefined));

// ─── what this tablet last saw ──────────────────────────────────────────────

const cacheOrder = (order: Order) => localDb.orders.put({ id: order.id, order });
const cachedOrder = async (id: string) => (await localDb.orders.get(id))?.order ?? null;

async function remember(key: string, value: unknown) {
  await localDb.meta.put({ key, value: JSON.stringify(value) });
}
async function recall<T>(key: string): Promise<T | null> {
  const row = await localDb.meta.get(key);
  return row ? (JSON.parse(row.value) as T) : null;
}

// ─── errors ─────────────────────────────────────────────────────────────────

const noCopy = () =>
  new ApiError(
    0,
    'NETWORK',
    'Cannot reach the Relay, and this tablet has no saved copy of that yet. Try again when it is back.',
  );

/** Rules that said no while working offline answer like the Relay would. */
function asApiError(e: unknown): unknown {
  if (e instanceof PosError) return new ApiError(e.statusCode, e.code, e.message);
  if (e instanceof local.TableTaken)
    return new ApiError(409, 'TABLE_OCCUPIED', e.message, { orderId: e.orderId });
  return e;
}

const isNetwork = (e: unknown) => e instanceof ApiError && e.code === 'NETWORK';
const onRelay = () => relayLink.get().onRelay;
const unreachable = () => relayLink.get().onRelay && !relayLink.get().reachable;

// ─── making a change ────────────────────────────────────────────────────────

async function enqueueChange(commandId: string, change: QueuedChange) {
  await localDb.enqueue(KIND, change, commandId);
  await refreshQueue();
}

/**
 * Send a change now; when the Relay is out of reach (or this order has changes waiting, which must go first)
 * apply it here and queue it instead. Off a Relay (the cloud) nothing is ever queued.
 */
async function change(opts: {
  orderId: string;
  /** The order to change when working offline (an order being opened has none). */
  base: () => Promise<Order | null>;
  apply: (base: Order | null) => Order | Promise<Order>;
  online: (commandId: string) => Promise<Order>;
  /** The request to keep, once the change has been applied here. */
  queued: (next: Order) => Omit<QueuedChange, 'token' | 'by' | 'orderId' | 'at'>;
}): Promise<Order> {
  await ready();
  const commandId = newId();
  const waiting = state.orderIds.includes(opts.orderId);
  if (!onRelay() || (!waiting && !unreachable())) {
    try {
      const order = await opts.online(commandId);
      await cacheOrder(order);
      return order;
    } catch (e) {
      if (!isNetwork(e) || !onRelay()) throw e;
      // The line dropped (twice, the request already sent it again once): keep it, with the same id.
    }
  }
  let next: Order;
  try {
    next = await opts.apply(await opts.base());
  } catch (e) {
    throw asApiError(e);
  }
  await cacheOrder(next);
  await enqueueChange(commandId, {
    ...opts.queued(next),
    orderId: opts.orderId,
    token: session.get(),
    by: actor,
    at: new Date().toISOString(),
  });
  return next;
}

const orWithout = <T extends { version?: number }>(body: T): Omit<T, 'version'> => {
  const { version: _version, ...rest } = body;
  return rest;
};

export const pos = {
  menu: async (locationId: string): Promise<PosMenu> => {
    try {
      const menu = await api.menu(locationId);
      await remember(`menu:${locationId}`, menu);
      return menu;
    } catch (e) {
      const saved = isNetwork(e) && onRelay() ? await recall<PosMenu>(`menu:${locationId}`) : null;
      if (saved) return saved;
      throw e;
    }
  },

  /** The floor from the Relay, or the last one this tablet saw; either way with its own unsent orders on it. */
  floor: async (locationId: string, signal?: AbortSignal): Promise<Floor> => {
    await ready();
    let floor: Floor;
    try {
      floor = await api.floor(locationId, signal);
      await remember(`floor:${locationId}`, floor);
    } catch (e) {
      const saved = isNetwork(e) && onRelay() ? await recall<Floor>(`floor:${locationId}`) : null;
      if (!saved) throw e;
      floor = saved;
    }
    if (state.orderIds.length === 0) return floor;
    const mine = await localDb.orders.bulkGet([...state.orderIds]);
    return local.mergeLocalFloor(
      floor,
      mine.flatMap((m) => (m ? [m.order] : [])),
    );
  },

  order: async (id: string): Promise<Order> => {
    await ready();
    // Changes waiting for the Relay: this tablet's copy is the newer one.
    if (state.orderIds.includes(id)) {
      const mine = await cachedOrder(id);
      if (mine) return mine;
    }
    try {
      const order = await api.order(id);
      await cacheOrder(order);
      return order;
    } catch (e) {
      const saved = isNetwork(e) && onRelay() ? await cachedOrder(id) : null;
      if (saved) return saved;
      throw e;
    }
  },

  openOrder: (body: {
    locationId: string;
    type: 'dine_in' | 'takeaway';
    tableId?: string | null;
    covers: number;
  }): Promise<Order> => {
    const id = newId();
    return change({
      orderId: id,
      base: async () => null,
      apply: () => openOffline(id, body),
      online: (commandId) => api.openOrder({ ...body, id }, commandId),
      queued: (next) => ({
        method: 'POST',
        path: '/orders',
        body: { ...body, id },
        label: next.tableName ? `Open table ${next.tableName}` : 'Open takeaway',
      }),
    });
  },

  updateOrder: (
    id: string,
    body: { version: number; covers?: number; note?: string | null },
  ): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.updateOrderLocal(need(o), body),
      online: (commandId) => api.updateOrder(id, body, commandId),
      queued: () => ({
        method: 'PATCH',
        path: `/orders/${id}`,
        body: orWithout(body),
        label: body.covers !== undefined ? `Guests: ${body.covers}` : 'Order note',
      }),
    }),

  addLine: async (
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
  ): Promise<Order> => {
    const lineId = newId();
    const full = { ...body, lineId };
    const order = await cachedOrder(id);
    const menu = order ? await recall<PosMenu>(`menu:${order.locationId}`) : null;
    const item = menu?.categories.flatMap((c) => c.items).find((i) => i.id === body.menuItemId);
    return change({
      orderId: id,
      base: async () => order,
      apply: (o) => {
        if (!menu) throw noCopy();
        return local.addLineLocal(need(o), menu, full);
      },
      online: (commandId) => api.addLine(id, full, commandId),
      queued: () => ({
        method: 'POST',
        path: `/orders/${id}/lines`,
        body: orWithout(full),
        label: `${body.quantity}× ${item?.name ?? 'item'}`,
      }),
    });
  },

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
  ): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.updateLineLocal(need(o), lineId, body),
      online: (commandId) => api.updateLine(id, lineId, body, commandId),
      queued: () => ({
        method: 'PATCH',
        path: `/orders/${id}/lines/${lineId}`,
        body: orWithout(body),
        label: 'Item changed',
      }),
    }),

  /** A new item taken off. (Voiding one that was sent is money-adjacent and needs the Relay.) */
  removeLine: (id: string, lineId: string, version: number): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.removeLineLocal(need(o), lineId),
      online: (commandId) => api.removeLine(id, lineId, version, undefined, commandId),
      queued: () => ({
        method: 'DELETE',
        path: `/orders/${id}/lines/${lineId}`,
        label: 'Item removed',
      }),
    }),

  send: async (id: string, version: number): Promise<{ order: Order; ticketIds: string[] }> => {
    const order = await change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.sendLocal(need(o), new Date()),
      online: async (commandId) => (await api.send(id, version, commandId)).order,
      queued: () => ({
        method: 'POST',
        path: `/orders/${id}/send`,
        body: {},
        label: 'Send to kitchen',
      }),
    });
    return { order, ticketIds: [] };
  },

  cancel: (id: string, version: number): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.cancelLocal(need(o), new Date()),
      online: (commandId) => api.cancel(id, version, commandId),
      queued: () => ({
        method: 'POST',
        path: `/orders/${id}/cancel`,
        body: {},
        label: 'Cancel order',
      }),
    }),
};

function need(order: Order | null): Order {
  if (!order) throw noCopy();
  return order;
}

/** An order opened from the floor and menu this tablet saved (it is queued by `change`). */
async function openOffline(
  id: string,
  body: {
    locationId: string;
    type: 'dine_in' | 'takeaway';
    tableId?: string | null;
    covers: number;
  },
): Promise<Order> {
  const [menu, floor, known] = await Promise.all([
    recall<PosMenu>(`menu:${body.locationId}`),
    recall<Floor>(`floor:${body.locationId}`),
    localDb.orders.toArray(),
  ]);
  if (!floor) throw noCopy();
  let order: Order;
  try {
    order = local.openLocal({
      id,
      ...body,
      menu,
      floor,
      known: known.map((k) => k.order),
      staffName: actor ?? 'This tablet',
      now: new Date(),
    });
  } catch (e) {
    throw asApiError(e);
  }
  return order;
}

// ─── sending what waited ────────────────────────────────────────────────────

let flushing: Promise<void> | null = null;

/** Send the waiting changes, oldest first, each with its own command id. Stops when the Relay stops answering. */
export function flush(): Promise<void> {
  flushing ??= run().finally(() => {
    flushing = null;
  });
  return flushing;
}

type Outcome = 'sent' | 'refused' | 'stop';

async function sendOne(item: OutboxItem): Promise<Outcome> {
  const c = item.payload as QueuedChange;
  const tokens = [c.token, session.get()].filter((t, i, all) => t !== null && all.indexOf(t) === i);
  if (tokens.length === 0) tokens.push(null);
  for (const [i, token] of tokens.entries()) {
    try {
      // Our own command id: a change that got through before the line dropped is answered from the Relay's memory.
      await request(c.path, {
        method: c.method,
        body: c.body,
        commandId: item.id,
        token,
        quiet: true,
        occurredAt: c.at,
      });
      await localDb.outbox.delete(item.id);
      return 'sent';
    } catch (e) {
      if (!(e instanceof ApiError)) return 'stop';
      if (e.code === 'NETWORK' || e.status === 503) return 'stop';
      if (e.status === 401) {
        if (i < tokens.length - 1) continue;
        waitingForSignIn = true;
        return 'stop';
      }
      await localDb.outbox.update(item.id, { status: 'failed', error: e.message });
      return 'refused';
    }
  }
  return 'stop';
}

async function run() {
  await ready();
  await refreshQueue();
  const touched = new Set<string>();
  const dead = new Set<string>();
  for (const item of (await changes()).filter((i) => i.status === 'pending')) {
    const c = item.payload as QueuedChange;
    if (dead.has(c.orderId)) {
      await localDb.outbox.update(item.id, {
        status: 'failed',
        error: 'An earlier change to this order was refused, so this one was not sent.',
      });
      continue;
    }
    const outcome = await sendOne(item);
    if (outcome === 'stop') break;
    touched.add(c.orderId);
    if (outcome === 'refused') dead.add(c.orderId);
  }
  await refreshQueue();
  // The Relay's copy is the truth again for orders with nothing left waiting.
  for (const id of touched) {
    if (state.orderIds.includes(id) || isClockKey(id)) continue;
    try {
      await cacheOrder(await api.order(id));
    } catch (e) {
      // An order the Relay never accepted: forget the local copy.
      if (e instanceof ApiError && e.status === 404) await localDb.orders.delete(id);
    }
  }
}

/** Refused changes are read and dismissed by the staff; the order is shown as the Relay has it. */
export async function dismissFailed(id: string) {
  await localDb.outbox.delete(id);
  await refreshQueue();
}

/** Watch the link: send what waited when the Relay answers, when someone signs in, and every few seconds. */
export function startReplay(): () => void {
  void ready().then(() => maybe());
  function maybe() {
    if (state.pending === 0 || !relayLink.get().reachable || waitingForSignIn) return;
    void flush();
  }
  const timer = setInterval(maybe, 3_000);
  const offLink = relayLink.subscribe(maybe);
  const offSession = session.onChange(() => {
    waitingForSignIn = false;
    maybe();
  });
  return () => {
    clearInterval(timer);
    offLink();
    offSession();
  };
}

/**
 * The clock on this tablet (phase 6 slices 2 and 3). On a Relay that cannot be reached, a clock-in, break or clock-out
 * is applied here (`local-clock.ts`) and queued like an order change, under the key `clock:<membership>`, with the
 * tablet's time; the Relay records it at that time when it arrives. The tablet makes the entry's id, so a clock-in
 * queued offline keeps it. `me` is whose clock it is.
 */
const clockKey = (membershipId: string) => `clock:${membershipId}`;
export const isClockKey = (key: string) => key.startsWith('clock:');

async function keepClock(membershipId: string, state: ClockState, asOf: string) {
  await remember(clockKey(membershipId), { state, asOf } satisfies LocalClock);
  return state;
}

async function clockChange(
  me: { membershipId: string },
  step: ClockStep,
  label: string,
  path: string,
  body: unknown,
): Promise<ClockState> {
  await ready();
  const key = clockKey(me.membershipId);
  const commandId = newId();
  const waiting = state.orderIds.includes(key);
  if (!onRelay() || (!waiting && !unreachable())) {
    try {
      const answer = await request<ClockState>(path, { method: 'POST', body, commandId });
      return await keepClock(me.membershipId, answer, new Date().toISOString());
    } catch (e) {
      if (!isNetwork(e) || !onRelay()) throw e;
    }
  }
  const saved = await recall<LocalClock>(key);
  if (!saved) throw noCopy();
  const at = new Date().toISOString();
  let next: LocalClock;
  try {
    next = applyClock(saved, step, at);
  } catch (e) {
    if (e instanceof ClockRefused) throw new ApiError(e.status, e.code, e.message);
    throw e;
  }
  await remember(key, next);
  await enqueueChange(commandId, {
    method: 'POST',
    path,
    body,
    label,
    orderId: key,
    token: session.get(),
    by: actor,
    at,
  });
  return next.state;
}

export const clockOps = {
  state: async (me: { membershipId: string }): Promise<ClockState> => {
    await ready();
    const key = clockKey(me.membershipId);
    // Changes still waiting are newer than the Relay's answer: show this tablet's copy.
    if (!state.orderIds.includes(key)) {
      try {
        return await keepClock(me.membershipId, await api.clock(), new Date().toISOString());
      } catch (e) {
        if (!isNetwork(e) || !onRelay()) throw e;
      }
    }
    const saved = await recall<LocalClock>(key);
    if (!saved) throw noCopy();
    return clockAt(saved, new Date().toISOString()).state;
  },
  clockIn: (me: { membershipId: string }, jobRoleId: string | null) => {
    const id = newId();
    return clockChange(me, { kind: 'in', jobRoleId, id }, 'Clock in', '/terminal/clock-in', {
      jobRoleId,
      id,
    });
  },
  clockOut: (me: { membershipId: string }) =>
    clockChange(me, { kind: 'out' }, 'Clock out', '/terminal/clock-out', {}),
  breakStart: (me: { membershipId: string }) =>
    clockChange(me, { kind: 'break-start' }, 'Start break', '/terminal/break-start', {}),
  breakEnd: (me: { membershipId: string }) =>
    clockChange(me, { kind: 'break-end' }, 'End break', '/terminal/break-end', {}),
};
