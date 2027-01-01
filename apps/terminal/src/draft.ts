import {
  DEFAULT_DISCOUNT_LIMIT,
  newId,
  OTHER_DISCOUNT,
  type Delivery,
  type DiscountKind,
  type Order,
  type OrderType,
  type PlaceChange,
  type PlaceOrderInput,
  type PosMenu,
} from '@tably/domain';
import {
  buildOrder,
  findDiscount,
  isAlcohol,
  menuChanges,
  planDiscount,
  PosError,
  priceLine,
  type LineRecord,
} from '@tably/pos-core';
import { localDb } from './local-db';
import type { PosItem } from './selection';

/*
 * A new order on the Order taking screen, before it is placed. It lives on this tablet only, for the person who is signed
 * in: nothing of it is on the server, and nobody else is shown it. It carries the id the order will have, so placing it
 * twice makes one order.
 */

export interface DraftLine {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  optionIds: string[];
  /** Their names, to show. */
  options: string[];
  /** One of it with its options, as it was when it was chosen. */
  unitPriceMinor: number;
  /** As it was then: for an item that is gone from the menu meanwhile. */
  taxRatePpm: number;
  alcohol: boolean;
  seat: number | null;
  course: number;
  note: string | null;
}

/** On the whole order. A manager's PIN for it is asked for when it is placed, and never kept. */
export interface DraftDiscount {
  /** From HQ's list, or null for one typed by hand. */
  discountId: string | null;
  kind: DiscountKind;
  value: number;
  reason: string | null;
}

export interface Draft {
  /** Location and person. */
  key: string;
  /** The id the order gets when it is placed. */
  orderId: string;
  /** The command that places exactly this: another one as soon as anything on it changes. */
  commandId: string;
  type: OrderType;
  tableId: string | null;
  covers: number;
  customer: { id: string; name: string } | null;
  /** Where it goes. Kept while another type is chosen for a moment, and only ever sent with a delivery. */
  delivery?: Delivery | null;
  lines: DraftLine[];
  discount: DraftDiscount | null;
  updatedAt: number;
}

export const MAX_LINE_QUANTITY = 99;
/** A draft nobody came back to is thrown away after a day. */
const KEEP_MS = 24 * 3_600_000;

export const draftKey = (locationId: string, membershipId: string) =>
  `${locationId}:${membershipId}`;

export const emptyDraft = (key: string, now = Date.now()): Draft => ({
  key,
  orderId: newId(),
  commandId: newId(),
  type: 'dine_in',
  tableId: null,
  covers: 2,
  customer: null,
  delivery: null,
  lines: [],
  discount: null,
  updatedAt: now,
});

/** With something changed on it: placing it is another command then. */
const changed = (draft: Draft, patch: Partial<Draft>): Draft => ({
  ...draft,
  ...patch,
  commandId: newId(),
  updatedAt: Date.now(),
});

/** Is there anything on it somebody would miss? */
export const isEmpty = (d: Draft) =>
  d.lines.length === 0 && !d.customer && !d.discount && !d.delivery;

/** Who a delivery goes to, once somebody typed it. */
export const deliveryOf = (d: Draft): Delivery | null =>
  d.type === 'delivery' ? (d.delivery ?? null) : null;

// ─── changing it ────────────────────────────────────────────────────────────

/** A table is for a dine-in order only. */
export const setType = (d: Draft, type: OrderType): Draft =>
  d.type === type
    ? d
    : changed(d, {
        type,
        ...(type === 'dine_in'
          ? {}
          : { tableId: null, lines: d.lines.map((l) => ({ ...l, seat: null })) }),
      });
export const setDetails = (
  d: Draft,
  patch: Partial<Pick<Draft, 'tableId' | 'covers' | 'customer' | 'delivery' | 'discount'>>,
): Draft => changed(d, patch);

const same = (a: DraftLine, b: DraftLine) =>
  a.menuItemId === b.menuItemId &&
  a.unitPriceMinor === b.unitPriceMinor &&
  a.seat === b.seat &&
  a.course === b.course &&
  a.note === b.note &&
  a.optionIds.join() === b.optionIds.join();

/** One more item. The same thing again counts up on the line that is there. */
export function addItem(
  d: Draft,
  menu: PosMenu,
  item: PosItem,
  optionIds: readonly string[],
  how: { quantity: number; seat: number | null; course: number; note: string | null },
): Draft {
  const { unitPriceMinor, modifiers } = priceLine(item, optionIds);
  const line: DraftLine = {
    id: newId(),
    menuItemId: item.id,
    name: item.name,
    quantity: how.quantity,
    optionIds: modifiers.map((m) => m.optionId),
    options: modifiers.map((m) => m.name),
    unitPriceMinor,
    taxRatePpm: menu.taxCategories.find((t) => t.id === item.taxCategoryId)?.ratePpm ?? 0,
    alcohol: isAlcohol(menu, item.id),
    seat: how.seat,
    course: how.course,
    note: how.note,
  };
  const there = d.lines.find(
    (l) => same(l, line) && l.quantity + line.quantity <= MAX_LINE_QUANTITY,
  );
  return changed(d, {
    lines: there
      ? d.lines.map((l) => (l === there ? { ...l, quantity: l.quantity + line.quantity } : l))
      : [...d.lines, line],
  });
}

export const editLine = (
  d: Draft,
  id: string,
  patch: Partial<Pick<DraftLine, 'quantity' | 'seat' | 'course' | 'note' | 'unitPriceMinor'>>,
): Draft => changed(d, { lines: d.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
export const removeLine = (d: Draft, id: string): Draft => {
  const lines = d.lines.filter((l) => l.id !== id);
  // With the last item its discount goes too: there is nothing to take it off.
  return changed(d, { lines, ...(lines.length === 0 ? { discount: null } : {}) });
};

// ─── what it comes to ───────────────────────────────────────────────────────

export interface DraftPreview {
  /** As the order would be, worked out with the server's rules. */
  order: Order;
  /** Items that are sold out, cost something else, or have other options now: to be decided before it is placed. */
  changes: PlaceChange[];
  /** The discount needs a manager's PIN (or, for somebody who may give it, a reason). */
  needsApproval: boolean;
  /** Why the discount cannot be given any more. */
  discountProblem: string | null;
}

/** The draft as an order, by the menu as it is now: each item at the price the waiter saw until they take the new one. */
export function previewOf(
  d: Draft,
  menu: PosMenu,
  about: { tableName: string | null; staffName: string },
): DraftPreview {
  const items = new Map(menu.categories.flatMap((c) => c.items).map((i) => [i.id, i]));
  const names = new Map(d.lines.map((l) => [l.menuItemId, l.name]));
  const lines = d.lines.map((l): LineRecord => {
    const item = items.get(l.menuItemId);
    const tax = menu.taxCategories.find((t) => t.id === item?.taxCategoryId);
    return {
      id: l.id,
      menuItemId: l.menuItemId,
      name: l.name,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      taxRatePpm: tax?.ratePpm ?? l.taxRatePpm,
      alcohol: item ? isAlcohol(menu, item.id) : l.alcohol,
      seat: l.seat,
      course: l.course,
      note: l.note,
      modifiers: l.optionIds.map((optionId, i) => ({
        optionId,
        groupName: '',
        name: l.options[i] ?? '',
        priceDeltaMinor: 0,
      })),
      status: 'pending',
      stationId: item?.stationId ?? null,
      ticketId: null,
      sentAt: null,
      voidReason: null,
      voidedByName: null,
      voidApprovedByName: null,
    };
  });
  const at = new Date(d.updatedAt).toISOString();
  const plan = (manager: boolean) =>
    planDiscount(
      { lines, hasPayments: false, billRequested: false },
      null,
      {
        ...findDiscount(menu, d.discount!, OTHER_DISCOUNT),
        id: d.orderId,
        reason: d.discount!.reason ?? '-',
        at,
        byName: about.staffName,
        approvedByName: null,
      },
      { manager, limit: menu.discounts?.limit ?? DEFAULT_DISCOUNT_LIMIT },
    ).given;
  let given: ReturnType<typeof plan> | null = null;
  let needsApproval = false;
  let discountProblem: string | null = null;
  if (d.discount && lines.length > 0)
    try {
      given = plan(false);
    } catch (e) {
      if (!(e instanceof PosError)) throw e;
      needsApproval = e.code === 'APPROVAL_REQUIRED';
      try {
        if (needsApproval) given = plan(true);
        else discountProblem = e.message;
      } catch (again) {
        if (!(again instanceof PosError)) throw again;
        needsApproval = false;
        discountProblem = again.message;
      }
    }
  return {
    order: buildOrder({
      order: {
        id: d.orderId,
        locationId: menu.locationId,
        orderNumber: 0,
        tradingDay: at.slice(0, 10),
        type: d.type,
        status: 'open',
        tableId: d.tableId,
        covers: d.covers,
        note: null,
        version: 1,
        currency: menu.currency,
        openedAt: at,
        openedByName: about.staffName,
        closedAt: null,
        customerId: d.customer?.id ?? null,
        delivery: deliveryOf(d),
        discount: given,
      },
      lines,
      payments: [],
      tableName: about.tableName,
      customerName: d.customer?.name ?? null,
    }),
    changes: menuChanges(menu, d.lines.map(wanted), (id) => names.get(id) ?? null),
    needsApproval,
    discountProblem,
  };
}

const wanted = (l: DraftLine) => ({
  id: l.id,
  menuItemId: l.menuItemId,
  quantity: l.quantity,
  modifierOptionIds: l.optionIds,
  seat: l.seat,
  course: l.course,
  note: l.note,
  unitPriceMinor: l.unitPriceMinor,
});

/** What is sent to place it. The reason for a discount may come from the manager who approves it. */
export const placementOf = (
  d: Draft,
  locationId: string,
  totalMinor: number,
  reason: string | null = d.discount?.reason ?? null,
): PlaceOrderInput => ({
  id: d.orderId,
  locationId,
  type: d.type,
  tableId: d.type === 'dine_in' ? d.tableId : null,
  covers: d.type === 'dine_in' ? d.covers : 1,
  customerId: d.customer?.id ?? null,
  delivery: deliveryOf(d),
  lines: d.lines.map(wanted),
  discount: d.discount
    ? {
        discountId: d.discount.discountId,
        kind: d.discount.kind,
        value: d.discount.value,
        reason,
      }
    : null,
  totalMinor,
});

/** An order the Relay refused after the tablet had taken it offline, as a draft again: to be changed and placed anew. */
export const draftAgain = (key: string, refused: Draft): Draft => ({
  ...refused,
  key,
  orderId: newId(),
  commandId: newId(),
  lines: refused.lines.map((l) => ({ ...l, id: newId() })),
  updatedAt: Date.now(),
});

// ─── where it is kept ───────────────────────────────────────────────────────

export const drafts = {
  /** Old ones, anybody's, are thrown away: when the terminal starts, and whenever one is opened. */
  sweep: (now = Date.now()): Promise<unknown> =>
    localDb.drafts.filter((d) => d.updatedAt < now - KEEP_MS).delete(),
  /** The person's own, or a new one. */
  async load(key: string, now = Date.now()): Promise<Draft> {
    await drafts.sweep(now);
    return (await localDb.drafts.get(key)) ?? emptyDraft(key, now);
  },
  /** Nothing chosen yet is nothing to keep. */
  save: (d: Draft): Promise<unknown> =>
    isEmpty(d) && d.tableId === null && d.type === 'dine_in'
      ? localDb.drafts.delete(d.key)
      : localDb.drafts.put(d),
  clear: (key: string): Promise<void> => localDb.drafts.delete(key),
};
