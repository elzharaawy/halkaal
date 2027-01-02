import {
  BILL_CONFLICT,
  cashExpenseReason,
  holdCode,
  isBillHeld,
  newId,
  orderPlace,
  type Approval,
  type BillHold,
  type CashMovementInput,
  type ClockState,
  type Delivery,
  type DrawerExpenseCategory,
  type Floor,
  type Order,
  type OrderType,
  type PosMenu,
  type Shift,
} from '@tably/domain';
import { PosError } from '@tably/pos-core';
import { useSyncExternalStore } from 'react';
import { api, ApiError, relayLink, request, session } from './api';
import { deliveryOf, draftAgain, drafts, isEmpty, placementOf, type Draft } from './draft';
import { localDb, type OutboxItem } from './local-db';
import { applyClock, clockAt, ClockRefused, type ClockStep, type LocalClock } from './local-clock';
import * as local from './local-order';
import { sealApproval, type SealedApproval } from './seal';

/**
 * The tablet keeps taking orders when its Relay cannot be reached (plan decision 2, phase 2 slice 8):
 * opening an order, adding, changing and removing new items, covers, notes, sending to the kitchen and
 * cancelling. Each change is priced and checked here with the same pos-core rules, shown at once, and kept
 * in the IndexedDB outbox under its command id. When the Relay answers again the changes go out oldest
 * first with those ids, so one that already got through (the answer was lost) is answered from the Relay's
 * memory and never applies twice. Giving items free, discounts above the staff limit and cash in or out of the drawer work the same way, with a
 * manager's PIN sealed for the Relay (`seal.ts`). Payments, refunds, voids, the count and receipts always need the Relay.
 * A change to a bill the Relay holds since its PC was paired again (`held-bills.ts` in `@tably/domain`) waits until it does not.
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
  /** Nothing made after it depends on it: when the Relay refuses it, later changes still go. */
  soft?: boolean;
  /** A whole order placed offline: as it was taken, to open it again when the Relay refuses it. */
  draft?: Draft;
}

/** A manager's approval, with their name for this tablet's copy. */
export interface GivenApproval extends Approval {
  name: string;
}

export interface FailedChange {
  id: string;
  orderId: string;
  label: string;
  error: string;
  /** It can be put back on the Order taking screen (`openAgain`). */
  again: boolean;
}

export interface QueueState {
  /** Changes waiting to go. */
  pending: number;
  /** Orders with changes waiting: their copy on this tablet is newer than the Relay's. */
  orderIds: readonly string[];
  /** Changes the Relay refused (the table was taken, the item was sent from another tablet ...). */
  failed: readonly FailedChange[];
  /** Orders with something given free under a PIN the Relay has not checked yet: they cannot close. */
  unchecked: readonly string[];
  /** Of those, the bills given free as a whole: nothing on them changes until the PIN is checked. */
  billsGiven: readonly string[];
}

const KIND = 'change';
const EMPTY: QueueState = {
  pending: 0,
  orderIds: [],
  failed: [],
  unchecked: [],
  billsGiven: [],
};
let state: QueueState = EMPTY;
let loaded: Promise<void> | null = null;
let actor: string | null = null;
let actorId: string | null = null;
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
export const setActor = (name: string | null, membershipId: string | null = null) => {
  actor = name;
  actorId = membershipId;
};

const changes = async (): Promise<OutboxItem[]> =>
  (await localDb.outbox.orderBy('createdAt').toArray()).filter((i) => i.kind === KIND);

export async function refreshQueue(): Promise<QueueState> {
  const items = await changes();
  const pending = items.filter((i) => i.status === 'pending');
  const comps = pending
    .map((i) => i.payload as QueuedChange)
    .filter((c) => c.path === `/orders/${c.orderId}/comps`);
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
        again: (i.payload as QueuedChange).draft !== undefined,
      })),
    unchecked: [...new Set(comps.map((c) => c.orderId))],
    billsGiven: comps.filter((c) => !(c.body as { lines?: unknown }).lines).map((c) => c.orderId),
  };
  const same =
    next.pending === state.pending &&
    next.orderIds.join() === state.orderIds.join() &&
    next.unchecked.join() === state.unchecked.join() &&
    next.billsGiven.join() === state.billsGiven.join() &&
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

/** What a tablet saw a week ago is no use to it any more, and may name a guest. What still waits to be sent stays. */
const KEEP_ORDERS_MS = 7 * 86_400_000;
export async function sweepOrders(now = Date.now()): Promise<void> {
  await ready();
  const before = new Date(now - KEEP_ORDERS_MS).toISOString();
  await localDb.orders
    .filter((o) => o.order.openedAt < before && !state.orderIds.includes(o.id))
    .delete();
}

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

const waitingForPin = () =>
  new ApiError(
    409,
    'WAITING_FOR_PIN',
    'This was given free with a PIN that is checked when the Relay is back. The bill stays open until then.',
  );

const billHeld = (hold: BillHold) => new ApiError(409, holdCode(hold.why), hold.message);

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
  queued: (
    next: Order,
    approval?: SealedApproval,
  ) => Omit<QueuedChange, 'token' | 'by' | 'orderId' | 'at'>;
  /** The caller's own id when it may ask again after a lost answer. */
  commandId?: string;
  /** Offline this needs a manager's PIN, whoever is signed in. */
  approval?: GivenApproval | null;
}): Promise<Order> {
  await ready();
  if (state.billsGiven.includes(opts.orderId)) throw waitingForPin();
  const commandId = opts.commandId ?? newId();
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
  const sealed = await sealFor(opts.approval, commandId);
  const base = await opts.base();
  // The Relay took no change to this bill when it was last asked: nothing more is put on it here.
  if (base?.hold) throw billHeld(base.hold);
  let next: Order;
  try {
    next = await opts.apply(base);
  } catch (e) {
    throw asApiError(e);
  }
  await cacheOrder(next);
  await enqueueChange(commandId, {
    ...opts.queued(next, sealed),
    orderId: opts.orderId,
    token: session.get(),
    by: actor,
    at: new Date().toISOString(),
  });
  return next;
}

const pinNeeded = () =>
  new ApiError(
    0,
    'APPROVAL_REQUIRED',
    'The Relay can’t be reached. Enter a manager’s PIN to do this offline.',
  );

/**
 * `undefined`: no approval is needed for this change. `null`: one is, and nobody gave it (they were allowed to do it
 * themselves while the Relay answered; by the time it hears of this their sign-in will have ended).
 */
async function sealFor(approval: GivenApproval | null | undefined, commandId: string) {
  if (approval === undefined) return undefined;
  if (approval === null) throw pinNeeded();
  return sealApproval(approval, commandId);
}
const pinOf = (a: GivenApproval | null | undefined): Approval | undefined =>
  a ? { membershipId: a.membershipId, pin: a.pin } : undefined;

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
      // Changed on this tablet while the answer was on its way: that copy stays.
      const mine = state.orderIds.includes(id) ? await cachedOrder(id) : null;
      if (mine) return mine;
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

  /**
   * A whole new order in one go (Order taking): opened, sent to the kitchen, its discount given. Without the Relay it is
   * made here and kept as one change; its discount goes after it as a change of its own, so a PIN that turns out to be
   * wrong never loses the order. `approval` as for `discount`: null when whoever gives it may do so themselves.
   */
  place: async (
    draft: Draft,
    locationId: string,
    given: {
      totalMinor: number;
      reason: string | null;
      approval: GivenApproval | null | undefined;
      discountLabel: string;
    },
  ): Promise<Order> => {
    await ready();
    const id = draft.orderId;
    const { discount, ...body } = placementOf(draft, locationId, given.totalMinor, given.reason);
    const place = {
      orderId: id,
      commandId: draft.commandId,
      base: async () => null,
      apply: async () => {
        const made = await placeOffline(draft, locationId);
        if (!discount) return made;
        // Whatever can say no to the discount says it now, before anything is kept.
        if (given.approval === null) throw pinNeeded();
        const menu = (await recall<PosMenu>(`menu:${locationId}`))!;
        local.discountLocal(
          made,
          menu,
          { lineId: null, ...discount },
          {
            manager: given.approval !== undefined,
            reason: given.reason,
            byName: actor ?? 'This tablet',
            approvedByName: given.approval?.name ?? null,
            now: new Date(),
          },
        );
        return made;
      },
      online: (commandId: string) =>
        api.placeOrder(
          {
            ...body,
            discount: discount ? { ...discount, approval: pinOf(given.approval) } : null,
          },
          commandId,
        ),
      queued: (next: Order) => ({
        method: 'POST' as const,
        path: '/orders/place',
        body,
        label: next.tableName ? `Order for table ${next.tableName}` : `${orderPlace(next)} order`,
        draft,
      }),
    };
    // Kept already: this tablet was closed before its draft was cleared.
    const order = state.orderIds.includes(id) ? need(await cachedOrder(id)) : await change(place);
    if (!discount || order.discount) return order;
    // It may have gone out meanwhile: then it has a version of the Relay's.
    const { version } = state.orderIds.includes(id) ? order : await pos.order(id);
    return pos.discount(id, {
      version,
      lineId: null,
      discountId: discount.discountId,
      kind: discount.kind,
      value: discount.value,
      reason: given.reason,
      approval: given.approval,
      label: given.discountLabel,
      commandId: newId(),
    });
  },

  updateOrder: (
    id: string,
    body: {
      /** Left out: whatever the order's version is by now (saying that the bill was asked for hurts nobody's change). */
      version?: number;
      covers?: number;
      note?: string | null;
      billRequested?: boolean;
      customerId?: string | null;
      delivery?: Delivery;
    },
    /** The chosen customer's name, to show while the change waits to be sent. */
    customerName: string | null = null,
  ): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.updateOrderLocal(need(o), { ...body, customerName }, new Date()),
      online: (commandId) => api.updateOrder(id, body, commandId),
      queued: () => ({
        method: 'PATCH',
        path: `/orders/${id}`,
        body: orWithout(body),
        label:
          body.covers !== undefined
            ? `Guests: ${body.covers}`
            : body.billRequested !== undefined
              ? body.billRequested
                ? 'Bill requested'
                : 'Bill no longer requested'
              : body.customerId !== undefined
                ? 'Customer'
                : body.delivery
                  ? 'Delivery details'
                  : 'Order note',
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

  /** Give items (or, with no `lines`, the whole bill, which closes it) free. `approval` null: none was asked for. */
  comp: (
    id: string,
    body: {
      version: number;
      lines?: { lineId: string; quantity: number }[];
      reason: string;
      label: string;
      approval: GivenApproval | null;
      commandId: string;
    },
  ): Promise<Order> =>
    change({
      orderId: id,
      commandId: body.commandId,
      approval: body.approval,
      base: () => cachedOrder(id),
      apply: (o) =>
        local.compLocal(need(o), body.lines, {
          reason: body.reason,
          at: new Date().toISOString(),
          byName: actor ?? 'This tablet',
          approvedByName: body.approval?.name ?? null,
        }),
      online: (commandId) =>
        api.comp(
          id,
          {
            version: body.version,
            lines: body.lines,
            reason: body.reason,
            approval: pinOf(body.approval),
          },
          commandId,
        ),
      queued: (_next, approval) => ({
        method: 'POST',
        path: `/orders/${id}/comps`,
        body: { lines: body.lines, reason: body.reason, approval },
        label: body.label,
        soft: true,
      }),
    }),

  /** Charge for an item again. */
  uncomp: (id: string, lineId: string, version: number): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.uncompLocal(need(o), lineId),
      online: (commandId) => api.uncomp(id, lineId, version, commandId),
      queued: () => ({
        method: 'POST',
        path: `/orders/${id}/lines/${lineId}/uncomp`,
        body: {},
        label: 'Charge for an item again',
        soft: true,
      }),
    }),

  /**
   * A discount on an item or the whole bill. `approval`: left out within the staff limit; above it a manager's, or null
   * when they give it themselves (offline their PIN is asked for too).
   */
  discount: async (
    id: string,
    body: local.WantedDiscount & {
      version: number;
      reason: string | null;
      label: string;
      approval: GivenApproval | null | undefined;
      commandId: string;
    },
  ): Promise<Order> => {
    const { lineId, discountId, kind, value, reason } = body;
    const wanted = { lineId, discountId, kind, value };
    return change({
      orderId: id,
      commandId: body.commandId,
      approval: body.approval,
      base: () => cachedOrder(id),
      apply: async (o) => {
        const order = need(o);
        const menu = await recall<PosMenu>(`menu:${order.locationId}`);
        if (!menu) throw noCopy();
        return local.discountLocal(order, menu, wanted, {
          manager: Boolean(body.approval),
          reason,
          byName: actor ?? 'This tablet',
          approvedByName: body.approval?.name ?? null,
          now: new Date(),
        });
      },
      online: (commandId) =>
        api.discount(
          id,
          { ...wanted, version: body.version, reason, approval: pinOf(body.approval) },
          commandId,
        ),
      queued: (_next, approval) => ({
        method: 'POST',
        path: `/orders/${id}/discount`,
        body: { ...wanted, reason, approval },
        label: body.label,
        soft: true,
      }),
    });
  },

  undiscount: (id: string, lineId: string | null, version: number): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => local.undiscountLocal(need(o), lineId),
      online: (commandId) => api.undiscount(id, lineId, version, commandId),
      queued: () => ({
        method: 'POST',
        path: `/orders/${id}/discount/remove`,
        body: { lineId },
        label: 'Discount taken off',
        soft: true,
      }),
    }),

  /** Close a bill with nothing left to pay. */
  closeFree: (id: string, version: number): Promise<Order> =>
    change({
      orderId: id,
      base: () => cachedOrder(id),
      apply: (o) => {
        // Nothing left to pay only if the PIN turns out right: the bill and its table wait for the Relay.
        if (state.unchecked.includes(id)) throw waitingForPin();
        return local.closeLocal(need(o), new Date().toISOString());
      },
      online: (commandId) => api.closeFree(id, version, commandId),
      queued: () => ({
        method: 'POST',
        path: `/orders/${id}/close`,
        body: {},
        label: 'Close bill',
        soft: true,
      }),
    }),
};

// ─── the cash drawer ────────────────────────────────────────────────────────

const drawerKey = (locationId: string) => `drawer:${locationId}`;
export const isDrawerKey = (key: string) => key.startsWith('drawer:');
const categoriesKey = (locationId: string) => `expense-categories:${locationId}`;

async function readDrawer(locationId: string): Promise<Shift | null> {
  const { shift } = await api.currentShift(locationId);
  await remember(drawerKey(locationId), { shift });
  return shift;
}

/**
 * The drawer as this tablet needs it: the open shift and what cash can be spent on. Both are kept, so cash in and out
 * goes on while the Relay is out of reach. Counting, closing and reports need the Relay.
 */
export const drawer = {
  /** The location's open drawer, or null. While cash waits to be sent, this tablet's copy. */
  current: async (locationId: string): Promise<Shift | null> => {
    await ready();
    if (!state.orderIds.includes(drawerKey(locationId))) {
      try {
        return await readDrawer(locationId);
      } catch (e) {
        if (!isNetwork(e) || !onRelay()) throw e;
      }
    }
    const saved = await recall<{ shift: Shift | null }>(drawerKey(locationId));
    if (!saved) throw noCopy();
    return saved.shift;
  },

  /** The drawer was opened, counted or closed here: the copy follows at once, the Relay may be gone the next second. */
  changed: (shift: Shift): Promise<void> =>
    remember(drawerKey(shift.locationId), { shift: shift.status === 'open' ? shift : null }).catch(
      () => undefined,
    ),

  categories: async (locationId: string): Promise<DrawerExpenseCategory[]> => {
    try {
      const { categories } = await api.expenseCategories(locationId);
      await remember(categoriesKey(locationId), categories);
      return categories;
    } catch (e) {
      const saved =
        isNetwork(e) && onRelay()
          ? await recall<DrawerExpenseCategory[]>(categoriesKey(locationId))
          : null;
      if (saved) return saved;
      throw e;
    }
  },

  /**
   * Cash in or out; with a category it is an expense. Its id is the change's, so it moves once however often it is
   * sent. `approval` null: none was asked for (cash in never needs one).
   */
  move: async (
    locationId: string,
    shift: Shift,
    cash: {
      kind: 'in' | 'out';
      amountMinor: number;
      reason: string;
      category: DrawerExpenseCategory | null;
      label: string;
      approval: GivenApproval | null;
      commandId: string;
    },
  ): Promise<Shift> => {
    await ready();
    const key = drawerKey(locationId);
    const path = `/shifts/${shift.id}/cash`;
    const body: CashMovementInput = {
      kind: cash.kind,
      amountMinor: cash.amountMinor,
      reason: cash.reason,
      id: cash.commandId,
      ...(cash.category ? { accountId: cash.category.id } : {}),
    };
    if (!onRelay() || (!state.orderIds.includes(key) && !unreachable())) {
      try {
        const next = await api.cashMovement(
          shift.id,
          { ...body, approval: pinOf(cash.approval) },
          cash.commandId,
        );
        await remember(key, { shift: next });
        return next;
      } catch (e) {
        if (!isNetwork(e) || !onRelay()) throw e;
      }
    }
    const saved = (await recall<{ shift: Shift | null }>(key))?.shift;
    if (!saved || saved.id !== shift.id)
      throw new ApiError(409, 'NO_OPEN_SHIFT', 'The cash drawer is not open');
    if (saved.countedAt)
      throw new ApiError(409, 'DRAWER_COUNTED', 'The drawer has been counted: no cash moves now');
    const approval = await sealFor(cash.kind === 'out' ? cash.approval : undefined, cash.commandId);
    const at = new Date().toISOString();
    const next: Shift = {
      ...saved,
      paidInMinor: saved.paidInMinor + (cash.kind === 'in' ? cash.amountMinor : 0),
      paidOutMinor: saved.paidOutMinor + (cash.kind === 'out' ? cash.amountMinor : 0),
      movements: [
        ...saved.movements,
        {
          id: cash.commandId,
          kind: cash.kind,
          amountMinor: cash.amountMinor,
          reason: cash.category ? cashExpenseReason(cash.category.name, cash.reason) : cash.reason,
          createdByName: actor ?? 'This tablet',
          approvedByName: cash.approval?.name ?? null,
          createdAt: at,
        },
      ],
    };
    await remember(key, { shift: next });
    await enqueueChange(cash.commandId, {
      method: 'POST',
      path,
      body: { ...body, approval },
      label: cash.label,
      orderId: key,
      token: session.get(),
      by: actor,
      at,
      soft: true,
    });
    return next;
  },

  /** Keep the copies fresh while the Relay answers, so they are there when it does not. */
  keep: (locationId: string): (() => void) => {
    const read = () => {
      if (!onRelay() || unreachable() || state.orderIds.includes(drawerKey(locationId))) return;
      void readDrawer(locationId).catch(() => undefined);
      void drawer.categories(locationId).catch(() => undefined);
    };
    read();
    const timer = setInterval(read, 60_000);
    return () => clearInterval(timer);
  },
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
    type: OrderType;
    tableId?: string | null;
    covers: number;
    delivery?: Delivery | null;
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
      staffId: actorId,
      now: new Date(),
    });
  } catch (e) {
    throw asApiError(e);
  }
  return order;
}

/** A whole order from a draft, by the floor and menu this tablet saved: opened, its items on it and sent. */
async function placeOffline(draft: Draft, locationId: string): Promise<Order> {
  const { type, tableId, covers, customer } = draft;
  const opened = await openOffline(draft.orderId, {
    locationId,
    type,
    tableId,
    covers,
    delivery: deliveryOf(draft),
  });
  const menu = await recall<PosMenu>(`menu:${locationId}`);
  if (!menu) throw noCopy();
  const named = customer
    ? local.updateOrderLocal(
        opened,
        { customerId: customer.id, customerName: customer.name },
        new Date(),
      )
    : opened;
  const full = draft.lines.reduce(
    (order, l) =>
      local.addLineLocal(order, menu, {
        lineId: l.id,
        menuItemId: l.menuItemId,
        quantity: l.quantity,
        modifierOptionIds: l.optionIds,
        seat: l.seat,
        course: l.course,
        note: l.note,
      }),
    named,
  );
  return local.sendLocal(full, new Date());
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

/** A change that will not be sent again: shown until dismissed, and its sealed PIN goes at once. */
async function fail(item: OutboxItem, error: string) {
  const c = item.payload as QueuedChange;
  const { approval: _pin, ...body } = (c.body ?? {}) as { approval?: unknown };
  await localDb.outbox.update(item.id, { status: 'failed', error, payload: { ...c, body } });
}

/** `held`: the bill takes no change now. It waits, and so do the later changes to this bill; others go on. */
type Outcome = 'sent' | 'refused' | 'held' | 'stop';

/** What this tablet shows of a bill with changes waiting is its own copy: it says there why they wait. */
async function markHeld(orderId: string, hold: BillHold | null) {
  const mine = await cachedOrder(orderId);
  if (mine && (mine.hold ?? null)?.why !== hold?.why) await cacheOrder({ ...mine, hold });
}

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
      await markHeld(c.orderId, null);
      return 'sent';
    } catch (e) {
      if (!(e instanceof ApiError)) return 'stop';
      if (e.code === 'NETWORK' || e.status === 503) return 'stop';
      if (e.status === 401) {
        if (i < tokens.length - 1) continue;
        waitingForSignIn = true;
        return 'stop';
      }
      if (isBillHeld(e.code)) {
        const why = e.code === BILL_CONFLICT ? 'conflict' : 'compare';
        await markHeld(c.orderId, { why, message: e.message });
        return 'held';
      }
      // A refused PIN the Relay keeps an alert of, for a manager to see on every terminal: nothing is left here.
      if ((e.details as { alertId?: string } | undefined)?.alertId)
        await localDb.outbox.delete(item.id);
      else await fail(item, e.message);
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
  const held = new Set<string>();
  for (const item of (await changes()).filter((i) => i.status === 'pending')) {
    const c = item.payload as QueuedChange;
    if (dead.has(c.orderId)) {
      await fail(item, 'An earlier change to this order was refused, so this one was not sent.');
      continue;
    }
    if (held.has(c.orderId)) continue;
    const outcome = await sendOne(item);
    if (outcome === 'stop') break;
    if (outcome === 'held') {
      held.add(c.orderId);
      continue;
    }
    touched.add(c.orderId);
    if (outcome === 'refused' && !c.soft) dead.add(c.orderId);
  }
  await refreshQueue();
  // The Relay's copy is the truth again for orders with nothing left waiting.
  for (const id of touched) {
    if (state.orderIds.includes(id) || isClockKey(id)) continue;
    if (isDrawerKey(id)) {
      await readDrawer(id.slice('drawer:'.length)).catch(() => undefined);
      continue;
    }
    try {
      await cacheOrder(await api.order(id));
    } catch (e) {
      // An order the Relay never accepted: forget the local copy.
      if (e instanceof ApiError && e.status === 404) await localDb.orders.delete(id);
    }
  }
}

const NOT_SENT =
  'It was not sent before this tablet lost its pairing. Check that nobody entered it on another device, then enter it again.';

/**
 * This tablet lost its pairing, or gets a new one: nothing it made before goes out under the new one. Whoever had to go on
 * without it has most likely entered it elsewhere, and the sign-ins it was made under ended with the pairing, so it would
 * count for whoever signs in next. Each change is listed until somebody has read it; an order being taken stays a draft.
 */
export async function setAside() {
  await refreshQueue();
  if (state.pending > 0) {
    const mine = [...state.orderIds];
    for (const item of await changes()) if (item.status === 'pending') await fail(item, NOT_SENT);
    await localDb.meta.bulkDelete(mine);
  }
  // Its copies of bills: with changes in them that nobody else has, and the details of guests.
  await localDb.orders.clear();
  await refreshQueue();
}

/** Refused changes are read and dismissed by the staff; the order is shown as the Relay has it. */
export async function dismissFailed(id: string) {
  await localDb.outbox.delete(id);
  await refreshQueue();
}

/**
 * An order the Relay refused, back on the Order taking screen as a draft of whoever asks. False: they are taking another
 * order, which has to be placed or cleared first.
 */
export async function openAgain(id: string, key: string): Promise<boolean> {
  const refused = (await localDb.outbox.get(id))?.payload as QueuedChange | undefined;
  if (!refused?.draft) return false;
  if (!isEmpty(await drafts.load(key))) return false;
  await drafts.save(draftAgain(key, refused.draft));
  await localDb.outbox.delete(id);
  // Its discount was refused with it and is on the draft too. What was added later stays listed as not saved.
  const after =
    refused.draft.discount &&
    state.failed.find((f) => f.orderId === refused.orderId && f.id !== id);
  const next = after && ((await localDb.outbox.get(after.id))?.payload as QueuedChange | undefined);
  if (after && next?.path.endsWith('/discount')) await localDb.outbox.delete(after.id);
  await refreshQueue();
  return true;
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
