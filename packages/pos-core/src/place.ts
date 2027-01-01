import {
  formatMinor,
  type Delivery,
  type Order,
  type PlaceChange,
  type PlaceOrder,
  type PosMenu,
} from '@tably/domain';
import { badRequest, PosError } from './errors';
import { findMenuItem, isAlcohol, priceLine } from './lines';
import type { LineRecord } from './orders';

/*
 * A new order placed in one go (terminal > Order taking). The tablet keeps the order as a draft and works its totals out
 * with these rules; the API and the Relay run them again on their own menu, so both come to the same cent or nothing is
 * placed.
 */

/** An item as the waiter chose it. */
export type WantedLine = Pick<
  PlaceOrder['lines'][number],
  | 'id'
  | 'menuItemId'
  | 'quantity'
  | 'modifierOptionIds'
  | 'seat'
  | 'course'
  | 'note'
  | 'unitPriceMinor'
>;

/** What the menu says now about an item the waiter chose: null when nothing changed. */
function changeOf(
  menu: PosMenu,
  line: WantedLine,
  nameOf: (menuItemId: string) => string | null,
): PlaceChange | null {
  const item = menu.categories.flatMap((c) => c.items).find((i) => i.id === line.menuItemId);
  const taxed = item && menu.taxCategories.some((t) => t.id === item.taxCategoryId);
  const at = { lineId: line.id, name: item?.name ?? nameOf(line.menuItemId) ?? 'An item' };
  if (!item || !taxed) return { ...at, kind: 'sold_out', unitPriceMinor: null };
  try {
    const { unitPriceMinor } = priceLine(item, line.modifierOptionIds);
    return unitPriceMinor === line.unitPriceMinor ? null : { ...at, kind: 'price', unitPriceMinor };
  } catch (e) {
    if (e instanceof PosError) return { ...at, kind: 'options', unitPriceMinor: null };
    throw e;
  }
}

/** The items that are sold out, cost something else, or whose options are no longer offered like that. */
export const menuChanges = (
  menu: PosMenu,
  lines: readonly WantedLine[],
  nameOf: (menuItemId: string) => string | null = () => null,
): PlaceChange[] => lines.flatMap((l) => changeOf(menu, l, nameOf) ?? []);

/** "Sold out: Lasagne. New price: Espresso $4.50 (was $4.00)." */
export function changesText(
  changes: readonly PlaceChange[],
  lines: readonly Pick<WantedLine, 'id' | 'unitPriceMinor'>[],
): string {
  const was = new Map(lines.map((l) => [l.id, l.unitPriceMinor]));
  const names = (kind: PlaceChange['kind'], text = (c: PlaceChange) => c.name) => [
    ...new Set(changes.filter((c) => c.kind === kind).map(text)),
  ];
  const parts: [string, string[]][] = [
    ['Sold out', names('sold_out')],
    ['Other options now', names('options')],
    [
      'New price',
      names(
        'price',
        (c) =>
          `${c.name} ${formatMinor(c.unitPriceMinor ?? 0)} (was ${formatMinor(was.get(c.lineId) ?? 0)})`,
      ),
    ],
  ];
  return parts
    .filter(([, list]) => list.length > 0)
    .map(([what, list]) => `${what}: ${list.join(', ')}.`)
    .join(' ');
}

const changed = (message: string, changes: PlaceChange[]) =>
  new PosError(409, 'MENU_CHANGED', message, { changes });

/**
 * The lines of a new order, priced by this menu and not sent yet. Anything that is not as the waiter saw it is 409
 * `MENU_CHANGED`, with every item it is about, and nothing is placed. `samePrices: false`: the order was taken while the
 * tablet was cut off and the guest has ordered, so a new price counts like for any order taken offline; only what
 * cannot be had any more is refused.
 */
export function placedLines(
  menu: PosMenu,
  lines: readonly WantedLine[],
  {
    nameOf,
    samePrices = true,
  }: { nameOf?: (menuItemId: string) => string | null; samePrices?: boolean } = {},
): LineRecord[] {
  if (lines.length === 0) throw badRequest('EMPTY_ORDER', 'There is nothing on this order yet');
  const changes = menuChanges(menu, lines, nameOf).filter((c) => samePrices || c.kind !== 'price');
  if (changes.length > 0) throw changed(changesText(changes, lines), changes);
  return lines.map((l) => {
    const item = findMenuItem(menu, l.menuItemId);
    const { unitPriceMinor, modifiers } = priceLine(item, l.modifierOptionIds);
    return {
      id: l.id,
      menuItemId: item.id,
      name: item.name,
      quantity: l.quantity,
      unitPriceMinor,
      taxRatePpm: menu.taxCategories.find((t) => t.id === item.taxCategoryId)!.ratePpm,
      alcohol: isAlcohol(menu, item.id),
      seat: l.seat ?? null,
      course: l.course,
      note: l.note || null,
      modifiers,
      status: 'pending',
      stationId: item.stationId,
      ticketId: null,
      sentAt: null,
      voidReason: null,
      voidedByName: null,
      voidApprovedByName: null,
    };
  });
}

/** The waiter told the guest this total. Another one (a new tax rate, a new staff limit) is theirs to see first. */
export function checkPlacedTotal(order: Pick<Order, 'totalMinor'>, totalMinor: number): void {
  if (order.totalMinor !== totalMinor)
    throw changed(
      `The total is ${formatMinor(order.totalMinor)} now, not ${formatMinor(totalMinor)}. Check the order and place it again.`,
      [],
    );
}

const sameDelivery = (a: Delivery | null | undefined, b: Delivery | null | undefined) =>
  a?.name === b?.name && a?.phone === b?.phone && a?.address === b?.address;

/**
 * Is this order the one that was asked for? The same request sent again (a second tap, a lost answer) is answered with the
 * order it made. Whatever was done on the bill since does not matter, but what was asked for must be what was placed: a
 * draft changed after its answer was lost is another order, and the waiter must see the first one.
 */
export function samePlacement(order: Order, asked: PlaceOrder): boolean {
  const placed = order.lines.filter((l) => l.sentAt === order.openedAt);
  const d = asked.discount ?? null;
  const given = order.discount ?? null;
  return (
    order.locationId === asked.locationId &&
    order.type === asked.type &&
    order.tableId === (asked.tableId ?? null) &&
    order.covers === asked.covers &&
    (order.customerId ?? null) === (asked.customerId ?? null) &&
    sameDelivery(order.delivery, asked.delivery) &&
    (d?.discountId ?? null) === (given?.discountId ?? null) &&
    d?.kind === given?.kind &&
    d?.value === given?.value &&
    placed.length === asked.lines.length &&
    asked.lines.every((l) => {
      const was = placed.find((p) => p.id === l.id);
      const options = was?.modifiers.map((m) => m.optionId).sort();
      return (
        was !== undefined &&
        was.menuItemId === l.menuItemId &&
        was.quantity === l.quantity &&
        was.seat === (l.seat ?? null) &&
        was.course === l.course &&
        (was.note ?? null) === (l.note || null) &&
        options!.join() === [...new Set(l.modifierOptionIds)].sort().join()
      );
    })
  );
}

/** What a request with the id of another order gets: that order is there, and it is not this one. */
export const placedAlready = (order: Pick<Order, 'id' | 'orderNumber'>) =>
  new PosError(
    409,
    'ORDER_EXISTS',
    `This order was placed already, as #${order.orderNumber}, before your last change. Check it and add what is missing there.`,
    { orderId: order.id },
  );
