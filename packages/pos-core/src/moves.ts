import {
  allocate,
  chargedQuantity,
  MAX_SEAT,
  money,
  type CarriedDiscounts,
  type GivenDiscount,
  type LineComp,
  type OrderMoveKind,
} from '@tably/domain';
import { discountParts, discountsOf } from './discounts';
import { badRequest, conflict, PosError } from './errors';
import type { LineRecord } from './orders';

/*
 * Tables and waiters (docs/phase-10-plan.md, part 2): joining two bills, moving items between them, and whose bill it is.
 * Moving changes where things are, never what they come to: a line that leaves a bill takes its share of that bill's
 * discount along, to the cent.
 */

const MAX_COVERS = 100;
const MAX_NOTE = 200;

/** What the rules look at on a bill. */
export interface MoveState {
  readonly id: string;
  readonly status: string;
  readonly orderNumber: number;
  readonly hasPayments: boolean;
  /** A guest's online order: they follow it by its own number. */
  readonly online: boolean;
  readonly splitAt?: string | null | undefined;
  readonly mergedInto?: { orderNumber: number } | null | undefined;
}

/** Items may leave this bill, or be added to it from another. */
export function checkTakesItems(bill: MoveState): void {
  const n = `#${bill.orderNumber}`;
  if (bill.status !== 'open')
    throw conflict(
      'ORDER_CLOSED',
      bill.mergedInto
        ? `Bill ${n} was joined into #${bill.mergedInto.orderNumber}`
        : `Bill ${n} is closed`,
    );
  if (bill.hasPayments)
    throw conflict('HAS_PAYMENTS', `Bill ${n} already has a payment, so its items stay on it`);
  if (bill.splitAt)
    throw conflict(
      'BILL_IS_SPLIT',
      `Bill ${n} is being split. Finish it, or open Split bill and go back`,
    );
  if (bill.online)
    throw conflict('ONLINE_ORDER', `Bill ${n} is an online order, so it stays on its own`);
}

export function checkJoinable(from: MoveState, into: MoveState): void {
  if (from.id === into.id) throw badRequest('SAME_BILL', 'Choose another bill');
  checkTakesItems(from);
  checkTakesItems(into);
}

/** A bill as far as its items, guests and discounts go. */
export interface MovingBill<L extends LineRecord = LineRecord> {
  readonly lines: readonly L[];
  readonly discount?: GivenDiscount | null | undefined;
  readonly covers: number;
  readonly note?: string | null | undefined;
  readonly customerId?: string | null | undefined;
}

type Off = ReturnType<typeof discountsOf>;
type Share = CarriedDiscounts['shares'][number];

/** The line with its share of the whole-bill discount as an amount of its own, so another bill cannot change it. */
function freeze<L extends LineRecord>(
  line: L,
  bill: GivenDiscount | null | undefined,
  off: Off,
  apart: boolean,
): L {
  const shares: Share[] = [...(line.carried?.shares ?? [])];
  const mine = off.get(line.id);
  const amountMinor = mine ? discountParts(line, mine).billMinor : 0;
  if (bill && amountMinor > 0)
    shares.push({ given: bill, on: 'bill', amountMinor, quantity: chargedQuantity(line) });
  const separate = apart || Boolean(line.carried?.apart);
  return separate || shares.length > 0
    ? { ...line, carried: { apart: separate, shares } }
    : { ...line };
}

/** Everything on `from` as it arrives on `into`: both bills' items, discounts, tax and totals stay to the cent. */
export function planJoin<L extends LineRecord>(from: MovingBill<L>, into: MovingBill<L>) {
  const off = discountsOf(from.lines, from.discount);
  const apart = Boolean(from.discount ?? into.discount);
  const seats = into.lines.reduce((n, l) => Math.max(n, l.seat ?? 0), 0);
  const notes = [into.note, from.note].filter(Boolean).join(' · ');
  return {
    lines: from.lines.map((l) => {
      const seat = l.seat === null || l.seat + seats > MAX_SEAT ? null : l.seat + seats;
      return { ...freeze(l, from.discount, off, apart), seat };
    }),
    covers: Math.min(MAX_COVERS, from.covers + into.covers),
    note: notes ? notes.slice(0, MAX_NOTE) : null,
    customerId: into.customerId ?? from.customerId ?? null,
  };
}

/** The last `n` free ones, and the rest. */
function cutComps(comps: readonly LineComp[], n: number): { taken: LineComp[]; kept: LineComp[] } {
  const taken: LineComp[] = [];
  const kept: LineComp[] = [];
  let left = n;
  for (const c of [...comps].reverse()) {
    const take = Math.min(left, c.quantity);
    left -= take;
    if (take > 0) taken.unshift({ ...c, quantity: take });
    if (c.quantity > take) kept.unshift({ ...c, quantity: c.quantity - take });
  }
  return { taken, kept };
}

/** Part of a line goes: two lines with its price, whose free ones and discounts add up to what it had. */
function cutLine<L extends LineRecord>(line: L, off: Off, quantity: number, id: string) {
  const charged = chargedQuantity(line);
  // What is paid for goes first; a gift stays where it was given for as long as it can.
  const goes = Math.min(quantity, charged);
  const stays = charged - goes;
  const { taken, kept } = cutComps(line.comps ?? [], quantity - goes);
  const mine = off.get(line.id);
  const parts = mine ? discountParts(line, mine) : null;
  // The line is frozen, so all it has off is its own or what it brought.
  const shares: Share[] = parts ? [...parts.brought] : [];
  if (line.discount && parts && parts.ownMinor > 0)
    shares.unshift({
      given: line.discount,
      on: 'item',
      amountMinor: parts.ownMinor,
      quantity: charged,
    });
  const divided = shares.map((s) => {
    const [a, b] =
      charged > 0
        ? allocate(money(s.amountMinor), [goes, stays]).map((m) => m.amountMinor)
        : [0, 0];
    return { share: s, a: a!, b: b! };
  });
  const carried = (side: 'a' | 'b', of: number): CarriedDiscounts | null => {
    const mine = divided
      .filter((d) => d[side] > 0)
      .map((d) => ({ ...d.share, amountMinor: d[side], quantity: of }));
    const apart = Boolean(line.carried?.apart);
    return apart || mine.length > 0 ? { apart, shares: mine } : null;
  };
  return {
    goes: {
      ...line,
      id,
      quantity,
      comps: taken,
      discount: null,
      carried: carried('a', goes),
    },
    stays: {
      ...line,
      quantity: line.quantity - quantity,
      comps: kept,
      discount: null,
      carried: carried('b', stays),
    },
  };
}

/**
 * Items (or part of them) off one bill, to be added to `onto` or to a new bill. `discount` is what the first bill still has
 * as a whole: an amount off is used up by what its lines carry now, a percentage stays for what is ordered later.
 */
export function planMoveItems<L extends LineRecord>(
  from: Pick<MovingBill<L>, 'lines' | 'discount'>,
  items: readonly { lineId: string; quantity: number }[],
  { newId, onto }: { newId: () => string; onto?: Pick<MovingBill<L>, 'discount'> | undefined },
) {
  if (items.length === 0) throw badRequest('NOTHING_CHOSEN', 'Choose what to move');
  const want = new Map(items.map((i) => [i.lineId, i.quantity]));
  if (want.size !== items.length) throw badRequest('DUPLICATE_LINE', 'List each line once');
  for (const [lineId, quantity] of want) {
    const line = from.lines.find((l) => l.id === lineId);
    if (!line) throw conflict('UNKNOWN_LINE', 'That item is not on this bill any more');
    if (line.status === 'void') throw conflict('LINE_VOID', `${line.name} was voided`);
    if (quantity > line.quantity)
      throw conflict('TOO_MANY', `There are only ${line.quantity} × ${line.name}`);
  }
  if (from.lines.every((l) => l.status === 'void' || want.get(l.id) === l.quantity))
    throw conflict('WHOLE_BILL', 'That is everything: move the table or join the bills instead');

  const off = discountsOf(from.lines, from.discount);
  const apart = Boolean(from.discount);
  const frozen = from.lines.map((l) =>
    l.status === 'void' ? l : freeze(l, from.discount, off, apart),
  );
  const offNow = discountsOf(frozen, null);
  const stay: L[] = [];
  const goes: L[] = [];
  const cut: { from: string; to: string }[] = [];
  for (const line of frozen) {
    const quantity = want.get(line.id);
    if (quantity === undefined) stay.push(line);
    else if (quantity === line.quantity) goes.push({ ...line, seat: null });
    else {
      const two = cutLine(line, offNow, quantity, newId());
      cut.push({ from: line.id, to: two.goes.id });
      goes.push({ ...two.goes, seat: null });
      stay.push(two.stays);
    }
  }

  // A kitchen ticket goes along when all of it goes; else the part that goes becomes a ticket of its own.
  const ids = [...new Set(goes.flatMap((l) => (l.ticketId ? [l.ticketId] : [])))];
  const tickets = ids.map((id) => ({
    id,
    cutId: stay.some((l) => l.ticketId === id) ? newId() : null,
  }));
  const ticketOf = new Map(tickets.map((t) => [t.id, t.cutId ?? t.id]));

  let discount = from.discount ?? null;
  if (discount) {
    let used = 0;
    let byStaff = 0;
    for (const l of from.lines) {
      const mine = off.get(l.id);
      if (!mine) continue;
      const parts = discountParts(l, mine);
      used += parts.billMinor;
      if (!l.carried?.apart) {
        if (l.discount?.limit) byStaff += parts.ownMinor;
        for (const s of parts.brought)
          if (s.given.limit && s.on === 'item') byStaff += s.amountMinor;
      }
    }
    if (discount.kind === 'amount') discount = used > 0 ? null : discount;
    else if (discount.limit)
      discount = {
        ...discount,
        limit: {
          ...discount.limit,
          maxMinor: Math.max(0, discount.limit.maxMinor - used - byStaff),
        },
      };
  }
  return {
    stay,
    goes: goes.map((l) => ({
      ...l,
      ticketId: l.ticketId ? ticketOf.get(l.ticketId)! : null,
      ...(onto?.discount ? { carried: { shares: [], ...l.carried, apart: true } } : {}),
    })),
    discount,
    cut,
    tickets,
  };
}

/** What was moved, for the record: names and how many. */
export const movedItems = (lines: readonly Pick<LineRecord, 'name' | 'quantity' | 'status'>[]) =>
  lines.filter((l) => l.status !== 'void').map((l) => ({ name: l.name, quantity: l.quantity }));

/** How long a manager's PIN opens another waiter's bill for whoever asked. */
export const UNLOCK_MINUTES = 15;

/** Whose bill it is: who it was given to, else who opened it. */
export const waiterOf = (order: {
  serverMembershipId?: string | null | undefined;
  serverName?: string | null | undefined;
  openedByMembershipId?: string | null | undefined;
  openedByName: string | null;
}) =>
  order.serverMembershipId
    ? { membershipId: order.serverMembershipId, name: order.serverName ?? 'Staff' }
    : { membershipId: order.openedByMembershipId ?? null, name: order.openedByName ?? 'Staff' };

/**
 * Where a location protects them, only a bill's own waiter changes it, or somebody with `orders:change_others`, or whoever
 * a manager's PIN opened it for. An online order is nobody's.
 */
export function checkWaiter(input: {
  protect: boolean;
  waiter: { membershipId: string | null; name: string };
  online: boolean;
  me: string;
  allowed: boolean;
  unlockedAt: Date | null;
  now: Date;
  orderId?: string;
}): void {
  const { protect, waiter, online, me, allowed, unlockedAt, now, orderId } = input;
  if (!protect || allowed || online || waiter.membershipId === null || waiter.membershipId === me)
    return;
  if (unlockedAt && now.getTime() - unlockedAt.getTime() <= UNLOCK_MINUTES * 60_000) return;
  throw new PosError(
    403,
    'NOT_YOUR_BILL',
    `This is ${waiter.name}’s bill. A manager’s PIN opens it for you.`,
    orderId ? { orderId, serverName: waiter.name } : undefined,
  );
}

/** What was asked for, so that the same id with something else in it is noticed (`MOVE_EXISTS`). */
export const moveContent = (kind: OrderMoveKind, orderId: string, asked: object): string =>
  JSON.stringify([kind, orderId, asked]);
export const moveExists = () =>
  conflict(
    'MOVE_EXISTS',
    'That was already sent with something else in it. Look at both bills again.',
  );
