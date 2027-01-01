import {
  DEFAULT_DISCOUNT_LIMIT,
  newId,
  OTHER_DISCOUNT,
  type DiscountKind,
  type Floor,
  type FloorTable,
  type LineComp,
  type Delivery,
  type Order,
  type OrderType,
  type PosMenu,
} from '@tably/domain';
import {
  badRequest,
  buildOrder,
  checkChange,
  checkCloseFree,
  checkEditable,
  checkCancel,
  checkDelivery,
  checkRemoveDiscount,
  checkUncomp,
  conflict,
  findDiscount,
  findMenuItem,
  isAlcohol,
  planComp,
  planDiscount,
  priceLine,
  ticketsToSend,
  withoutCarried,
  type LineRecord,
} from '@tably/pos-core';

/**
 * The order rules the Relay applies, run on the tablet while the Relay cannot be reached. The same pos-core
 * rules price and check every change; the result is what the tablet shows until the change is sent, and the
 * Relay stays the judge when it arrives (it can still say no). Orders made here have no number yet.
 */

const rebuild = (order: Order, lines: readonly LineRecord[], patch: Partial<Order> = {}): Order =>
  buildOrder({
    order: { ...order, ...patch, version: order.version + 1 },
    lines,
    payments: order.payments,
    tableName: order.tableName,
    customerName: patch.customerName === undefined ? order.customerName : patch.customerName,
  });

const findLine = (order: Order, lineId: string) => {
  const line = order.lines.find((l) => l.id === lineId);
  if (!line) throw conflict('LINE_NOT_FOUND', 'That line is no longer on the order');
  return line;
};

/** Someone else's order (or one of this tablet's own) already holds the table. */
export class TableTaken extends Error {
  constructor(readonly orderId: string | null) {
    super('That table already has an open order');
  }
}

export function openLocal(input: {
  id: string;
  locationId: string;
  type: OrderType;
  tableId?: string | null;
  covers: number;
  /** Who a delivery goes to. */
  delivery?: Delivery | null;
  note?: string | null;
  menu: PosMenu | null;
  floor: Floor | null;
  /** Orders this tablet knows about and has not closed. */
  known: readonly Order[];
  staffName: string;
  /** Whose bill it is. */
  staffId?: string | null;
  now: Date;
}): Order {
  if (input.type === 'dine_in' && !input.tableId)
    throw badRequest('TABLE_REQUIRED', 'Choose a table for a dine-in order');
  if (input.type !== 'dine_in' && input.tableId)
    throw badRequest('TABLE_NOT_ALLOWED', 'Only a dine-in order has a table');
  checkDelivery(input.type, input.delivery);
  let tableName: string | null = null;
  if (input.tableId) {
    const table = input.floor?.tables.find((t) => t.id === input.tableId);
    if (!table) throw badRequest('TABLE_UNKNOWN', 'That table is not on the floor plan');
    const held = input.known.find((o) => o.tableId === input.tableId && o.status === 'open');
    if (table.order || held) throw new TableTaken(held?.id ?? table.order?.id ?? null);
    tableName = table.name;
  }
  return buildOrder({
    order: {
      id: input.id,
      locationId: input.locationId,
      orderNumber: 0,
      tradingDay: input.now.toISOString().slice(0, 10),
      type: input.type,
      status: 'open',
      tableId: input.tableId ?? null,
      covers: input.covers,
      delivery: input.delivery ?? null,
      note: input.note ?? null,
      version: 1,
      currency: input.menu?.currency ?? 'USD',
      openedAt: input.now.toISOString(),
      openedByName: input.staffName,
      serverMembershipId: input.staffId ?? null,
      serverName: input.staffId ? input.staffName : null,
      closedAt: null,
    },
    lines: [],
    payments: [],
    tableName,
  });
}

export function addLineLocal(
  order: Order,
  menu: PosMenu,
  input: {
    lineId: string;
    menuItemId: string;
    quantity: number;
    modifierOptionIds: readonly string[];
    seat: number | null;
    course: number;
    note?: string | null;
  },
): Order {
  checkChange(order);
  const item = findMenuItem(menu, input.menuItemId);
  const { unitPriceMinor, modifiers } = priceLine(item, input.modifierOptionIds);
  const tax = menu.taxCategories.find((t) => t.id === item.taxCategoryId);
  if (!tax) throw badRequest('ITEM_UNAVAILABLE', 'That item is not on the menu here');
  const line: LineRecord = {
    id: input.lineId,
    menuItemId: item.id,
    name: item.name,
    quantity: input.quantity,
    unitPriceMinor,
    taxRatePpm: tax.ratePpm,
    alcohol: isAlcohol(menu, item.id),
    seat: input.seat,
    course: input.course,
    note: input.note ?? null,
    modifiers,
    status: 'pending',
    stationId: item.stationId,
    ticketId: null,
    sentAt: null,
    voidReason: null,
    voidedByName: null,
    voidApprovedByName: null,
  };
  return rebuild(order, [...order.lines, line], { billRequestedAt: null });
}

export function updateLineLocal(
  order: Order,
  lineId: string,
  fields: { quantity?: number; seat?: number | null; course?: number; note?: string | null },
): Order {
  checkChange(order);
  checkEditable(findLine(order, lineId));
  return rebuild(
    order,
    order.lines.map((l) =>
      l.id === lineId
        ? {
            ...l,
            ...(fields.quantity !== undefined ? { quantity: fields.quantity } : {}),
            ...(fields.seat !== undefined ? { seat: fields.seat } : {}),
            ...(fields.course !== undefined ? { course: fields.course } : {}),
            ...(fields.note !== undefined ? { note: fields.note } : {}),
          }
        : l,
    ),
  );
}

/** A new line is taken off; one already sent is voided, and that needs the Relay (a reason, maybe a manager). */
export function removeLineLocal(order: Order, lineId: string): Order {
  checkChange(order);
  const line = findLine(order, lineId);
  if (line.status !== 'pending')
    throw conflict('NEEDS_RELAY', 'Voiding an item that was sent needs the Relay');
  return rebuild(
    order,
    order.lines.filter((l) => l.id !== lineId),
  );
}

export function updateOrderLocal(
  order: Order,
  fields: {
    covers?: number;
    note?: string | null;
    billRequested?: boolean;
    customerId?: string | null;
    customerName?: string | null;
    delivery?: Delivery;
  },
  now: Date,
): Order {
  checkChange(order);
  checkDelivery(order.type, fields.delivery);
  return rebuild(order, order.lines, {
    ...(fields.covers !== undefined ? { covers: fields.covers } : {}),
    ...(fields.note !== undefined ? { note: fields.note } : {}),
    ...(fields.billRequested !== undefined
      ? { billRequestedAt: fields.billRequested ? now.toISOString() : null }
      : {}),
    ...(fields.customerId !== undefined
      ? { customerId: fields.customerId, customerName: fields.customerName ?? null }
      : {}),
    ...(fields.delivery ? { delivery: fields.delivery } : {}),
  });
}

/** Pending lines become sent. The kitchen gets them (and prints them) when the Relay does. */
export function sendLocal(order: Order, now: Date): Order {
  checkChange(order);
  ticketsToSend(order.lines);
  return rebuild(
    order,
    order.lines.map((l) =>
      l.status === 'pending' ? { ...l, status: 'sent' as const, sentAt: now.toISOString() } : l,
    ),
  );
}

export function cancelLocal(order: Order, now: Date): Order {
  checkChange(order);
  checkCancel({
    hasPayments: order.payments.length > 0,
    hasSent: order.lines.some((l) => l.status === 'sent'),
  });
  return rebuild(order, order.lines, { status: 'void', closedAt: now.toISOString() });
}

/**
 * Items given free, or the whole bill (no `lines`). The PIN is checked when the Relay gets it, so here even a whole bill
 * stays open, on its table: the Relay closes it once the PIN is right.
 */
export function compLocal(
  order: Order,
  wanted: readonly { lineId: string; quantity: number }[] | undefined,
  given: Omit<LineComp, 'quantity'>,
): Order {
  checkChange(order);
  const plan = planComp(
    { lines: order.lines, hasPayments: order.payments.length > 0 },
    wanted,
    given,
  );
  const comps = new Map(plan.lines.map((l) => [l.lineId, l.comps]));
  const next = rebuild(
    order,
    order.lines.map((l) => ({ ...l, comps: comps.get(l.id) ?? l.comps })),
  );
  if (next.balanceMinor < 0)
    throw conflict('BELOW_PAID', 'More than that has already been paid on this bill');
  return next;
}

export function uncompLocal(order: Order, lineId: string): Order {
  checkChange(order);
  checkUncomp(findLine(order, lineId));
  return rebuild(
    order,
    order.lines.map((l) => (l.id === lineId ? { ...l, comps: [] } : l)),
  );
}

/** A discount on the whole bill takes the place of what its items brought from another one. */
const withoutBrought = (order: Order) =>
  order.lines.map((l) => ({ ...l, carried: withoutCarried(l, 'bill') }));

export interface WantedDiscount {
  /** Null: the whole bill. */
  lineId: string | null;
  /** From HQ's list, or null for one typed by hand. */
  discountId: string | null;
  kind: DiscountKind;
  value: number;
}

/** A discount on an item or the whole bill. Within the staff limit it needs nobody; `manager`: one approved it. */
export function discountLocal(
  order: Order,
  menu: PosMenu,
  wanted: WantedDiscount,
  by: {
    manager: boolean;
    reason: string | null;
    byName: string;
    approvedByName: string | null;
    now: Date;
  },
): Order {
  checkChange(order);
  const plan = planDiscount(
    {
      lines: order.lines,
      discount: order.discount,
      hasPayments: order.payments.length > 0,
      billRequested: Boolean(order.billRequestedAt),
    },
    wanted.lineId,
    {
      ...findDiscount(menu, wanted, OTHER_DISCOUNT),
      id: newId(),
      reason: by.reason,
      at: by.now.toISOString(),
      byName: by.byName,
      approvedByName: by.approvedByName,
    },
    { manager: by.manager, limit: menu.discounts?.limit ?? DEFAULT_DISCOUNT_LIMIT },
  );
  const next = plan.lineId
    ? rebuild(
        order,
        order.lines.map((l) =>
          l.id === plan.lineId
            ? { ...l, discount: plan.given, carried: withoutCarried(l, 'item') }
            : l,
        ),
      )
    : rebuild(order, withoutBrought(order), { discount: plan.given });
  if (next.balanceMinor < 0)
    throw conflict('BELOW_PAID', 'More than that has already been paid on this bill');
  return next;
}

export function undiscountLocal(order: Order, lineId: string | null): Order {
  checkChange(order);
  checkRemoveDiscount({ ...order, hasPayments: order.payments.length > 0 }, lineId);
  return lineId
    ? rebuild(
        order,
        order.lines.map((l) =>
          l.id === lineId ? { ...l, discount: null, carried: withoutCarried(l, 'item') } : l,
        ),
      )
    : rebuild(order, withoutBrought(order), { discount: null });
}

/** A bill with nothing left to pay is closed without a payment. */
export function closeLocal(order: Order, at: string): Order {
  checkChange(order);
  checkCloseFree(order);
  return rebuild(order, order.lines, { status: 'paid', closedAt: at });
}

/**
 * The floor as the Relay last described it, with this tablet's own unsent orders on it: they take their tables
 * and their place in "My tables" so the next guest is not seated twice.
 */
export function mergeLocalFloor(floor: Floor, local: readonly Order[]): Floor {
  const byId = new Map(local.map((o) => [o.id, o]));
  const open = (o: Order) => o.status === 'open';
  const tables: FloorTable[] = floor.tables.map((t) => {
    // The Relay's copy of an order this tablet changed is stale: drop it, then add the tablet's own.
    const stale = t.order && byId.has(t.order.id) ? null : t.order;
    const mine = local.find((o) => open(o) && o.tableId === t.id);
    const order = mine
      ? {
          id: mine.id,
          orderNumber: mine.orderNumber,
          covers: mine.covers,
          totalMinor: mine.totalMinor,
          openedAt: mine.openedAt,
          openedByName: mine.openedByName,
          serverMembershipId: mine.serverMembershipId,
          serverName: mine.serverName,
          allSent: mine.lines.every((l) => l.status !== 'pending'),
          billRequestedAt: mine.billRequestedAt ?? null,
        }
      : stale;
    return { ...t, order };
  });
  const takeaways = [
    ...floor.takeaways.filter((o) => !byId.has(o.id)),
    ...local.filter((o) => open(o) && !o.tableId),
  ];
  return { ...floor, tables, takeaways };
}
