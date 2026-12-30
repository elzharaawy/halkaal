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
import { discountParts, discountsOf, keepsLastCent, offAlone } from './discounts';
import { badRequest, conflict, PosError } from './errors';
import type { LineRecord } from './orders';

/*
 * Tables and waiters (docs/phase-10-plan.md, part 2): joining two bills, moving items between them, and whose bill it is.
 * Moving changes where things are, never what they come to: a line that leaves a bill takes its share of that bill's
 * discount along, to the cent. Before tax, two bills after a move are always exactly the bills before it.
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

/** Lines in the order a bill shows them. Odd cents go by place, so every plan starts from this order, here and in the cloud. */
export function inBillOrder<
  L extends { readonly id: string; readonly course: number; readonly createdAt: string },
>(lines: readonly L[]): L[] {
  return [...lines].sort(
    (a, b) =>
      a.course - b.course || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

/** What a line has off now, gift by gift, in cents for what is charged for now. */
function sharesNow(line: LineRecord, off: Off): Share[] {
  const mine = off.get(line.id);
  if (!mine) return [];
  const quantity = chargedQuantity(line);
  const parts = discountParts(line, mine);
  const shares = parts.brought.map((s) => ({ ...s, quantity }));
  if (line.discount && parts.ownMinor > 0)
    shares.unshift({ given: line.discount, on: 'item', amountMinor: parts.ownMinor, quantity });
  return shares.filter((s) => s.amountMinor > 0);
}

/** The last cent a bill keeps depends on what else is on it: written down on its line, no other bill can change it. */
function settleCent<L extends LineRecord>(lines: readonly L[], off: Off): L[] {
  const id = keepsLastCent(lines);
  return lines.map((l) =>
    l.id === id
      ? {
          ...l,
          discount: null,
          carried: { apart: Boolean(l.carried?.apart), shares: sharesNow(l, off) },
        }
      : l,
  );
}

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

/**
 * Everything on `from` as it arrives on `into`: both bills' items, discounts, tax and totals stay to the cent. `into` has the
 * lines that were there, one of them perhaps with its last cent written down.
 */
export function planJoin<L extends LineRecord>(from: MovingBill<L>, into: MovingBill<L>) {
  const off = discountsOf(from.lines, from.discount);
  const apart = Boolean(from.discount ?? into.discount);
  const seats = into.lines.reduce((n, l) => Math.max(n, l.seat ?? 0), 0);
  const notes = [into.note, from.note].filter(Boolean).join(' · ');
  return {
    into: settleCent(into.lines, discountsOf(into.lines, into.discount)),
    lines: settleCent(from.lines, off).map((l) => {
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

/**
 * What goes along of each amount when `goes` of a line's charged quantity go and `stays` stay. The parts are worked out
 * together, so neither side has more off than it costs, and each keeps a cent when the line has two.
 */
function divideShares(amounts: readonly number[], price: number, goes: number, stays: number) {
  const charged = goes + stays;
  if (charged === 0) return amounts.map(() => 0);
  const total = amounts.reduce((n, x) => n + x, 0);
  let along = allocate(money(total), [goes, stays])[0]!.amountMinor;
  if (goes > 0 && stays > 0 && total <= price * charged - 2)
    along = Math.max(total - (price * stays - 1), Math.min(along, price * goes - 1));
  const parts = amounts.map((x) => Math.floor((x * goes) / charged));
  let odd = along - parts.reduce((n, x) => n + x, 0);
  const byRest = amounts
    .map((x, i) => ({ i, rest: (x * goes) % charged }))
    .filter((x) => x.rest > 0)
    .sort((p, q) => q.rest - p.rest || p.i - q.i);
  for (const { i } of byRest) if (odd-- > 0) parts[i]! += 1;
  return parts;
}

/** Part of a line goes: two lines with its price, whose free ones and discounts add up to what it had. */
function cutLine<L extends LineRecord>(line: L, off: Off, quantity: number, id: string) {
  const charged = chargedQuantity(line);
  // What is paid for goes first; a gift stays where it was given for as long as it can.
  const goes = Math.min(quantity, charged);
  const stays = charged - goes;
  const { taken, kept } = cutComps(line.comps ?? [], quantity - goes);
  // The line is frozen, so all it has off is its own or what it brought.
  const shares = sharesNow(line, off);
  const along = divideShares(
    shares.map((s) => s.amountMinor),
    line.unitPriceMinor,
    goes,
    stays,
  );
  const carried = (part: (i: number) => number, of: number): CarriedDiscounts | null => {
    const mine = shares
      .map((s, i) => ({ ...s, amountMinor: part(i), quantity: of }))
      .filter((s) => s.amountMinor > 0);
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
      carried: carried((i) => along[i]!, goes),
    },
    stays: {
      ...line,
      quantity: line.quantity - quantity,
      comps: kept,
      discount: null,
      carried: carried((i) => shares[i]!.amountMinor - along[i]!, stays),
    },
  };
}

type Gift = Pick<Share, 'given' | 'on'>;

/**
 * Each bill keeps something to pay. Where one would be left with nothing, a cent of a discount changes places with the
 * other bill, by way of other items when it must, and only between items that discount counts for. Every discount stays
 * what it was. Refused only when no such way exists.
 */
function keepACent<L extends LineRecord>(
  stay: L[],
  goes: L[],
  giftsOf: (line: L) => ReadonlyMap<string, Gift>,
  paysThere: boolean,
): { stay: L[]; goes: L[] } {
  const off = offAlone([...stay, ...goes]);
  const rows = [...stay.map((l) => ({ l, side: 0 })), ...goes.map((l) => ({ l, side: 1 }))]
    .map(({ l, side }) => {
      const base = l.status === 'void' ? 0 : l.unitPriceMinor * chargedQuantity(l);
      const mine = off.get(l.id);
      return { l, side, base, net: mine ? base - mine.itemMinor - mine.billMinor : 0 };
    })
    .filter((r) => r.base > 0);
  const net = [0, 1].map((side) => rows.reduce((n, r) => n + (r.side === side ? r.net : 0), 0));
  const least = [0, 1].map((side) =>
    rows.some((r) => r.side === side) && !(side === 1 && paysThere) ? 1 : 0,
  );
  const short = [0, 1].find((side) => net[side]! < least[side]!);
  // A bill that had nothing to pay before has nothing to share out.
  if (short === undefined || net[0]! + net[1]! === 0) return { stay, goes };

  const other = 1 - short;
  type Row = (typeof rows)[number];
  const shares = new Map(rows.map((r) => [r, sharesNow(r.l, off)]));
  const steps = new Map<Row, { from: Row; gift: Gift } | null>();
  let reached: Row | undefined;
  if (net[other]! > least[other]!) {
    let level = rows.filter((r) => r.side === short);
    for (const r of level) steps.set(r, null);
    while (level.length > 0 && !reached) {
      const next: Row[] = [];
      for (const from of level)
        for (const share of shares.get(from)!)
          for (const to of rows)
            if (!steps.has(to) && giftsOf(to.l).has(share.given.id)) {
              steps.set(to, { from, gift: { given: share.given, on: share.on } });
              next.push(to);
            }
      // The item with most left to pay gives the cent.
      for (const r of next)
        if (r.side === other && r.net > 0 && r.net > (reached?.net ?? 0)) reached = r;
      level = next;
    }
  }
  if (!reached)
    throw conflict(
      'NOTHING_LEFT_TO_PAY',
      'Discounts take off almost the whole price, so one of the two bills would have nothing to pay. Move other items, or take the discount off first.',
    );

  const changed = new Map<string, Share[]>();
  const add = (r: Row, gift: Gift, cents: number) => {
    const now = changed.get(r.l.id) ?? shares.get(r)!;
    const there = now.some((s) => s.given.id === gift.given.id);
    const list = there
      ? now
      : [...now, { ...gift, amountMinor: 0, quantity: chargedQuantity(r.l) }];
    changed.set(
      r.l.id,
      list.map((s) =>
        s.given.id === gift.given.id ? { ...s, amountMinor: s.amountMinor + cents } : s,
      ),
    );
  };
  for (let at = reached, step = steps.get(at); step; at = step.from, step = steps.get(at)) {
    add(at, step.gift, 1);
    add(step.from, step.gift, -1);
  }
  const apply = (l: L): L => {
    const mine = changed.get(l.id);
    return mine
      ? {
          ...l,
          discount: null,
          carried: {
            apart: Boolean(l.carried?.apart),
            shares: mine.filter((s) => s.amountMinor > 0),
          },
        }
      : l;
  };
  return { stay: stay.map(apply), goes: goes.map(apply) };
}

/**
 * Items (or part of them) off one bill, to be added to `onto` or to a new bill. `discount` is what the first bill still has
 * as a whole: an amount off is used up by what its lines carry now, a percentage stays for what is ordered later. `onto` in
 * the answer has the lines that were on the other bill, one of them perhaps with its last cent written down.
 */
export function planMoveItems<L extends LineRecord>(
  from: Pick<MovingBill<L>, 'lines' | 'discount'>,
  items: readonly { lineId: string; quantity: number }[],
  {
    newId,
    onto,
  }: { newId: () => string; onto?: Pick<MovingBill<L>, 'lines' | 'discount'> | undefined },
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
  const frozen = settleCent(from.lines, off).map((l) =>
    l.status === 'void' ? l : freeze(l, from.discount, off, apart),
  );
  const offNow = offAlone(frozen);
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

  // The discounts that count for a line, also when its share was nothing; a part of a line has those of the line.
  const gifts = new Map<string, Map<string, Gift>>();
  for (const l of from.lines) {
    const list: Gift[] = [...(l.carried?.shares ?? [])];
    if (l.discount) list.push({ given: l.discount, on: 'item' });
    const bill = from.discount;
    if (bill && !l.carried?.apart && (bill.includesAlcohol || !l.alcohol))
      list.push({ given: bill, on: 'bill' });
    gifts.set(l.id, new Map(list.map((g) => [g.given.id, { given: g.given, on: g.on }])));
  }
  for (const c of cut) gifts.set(c.to, gifts.get(c.from)!);
  const offThere = onto ? discountsOf(onto.lines, onto.discount) : null;
  const paysThere = Boolean(
    onto?.lines.some((l) => {
      const mine = offThere!.get(l.id);
      return mine ? l.unitPriceMinor * chargedQuantity(l) > mine.itemMinor + mine.billMinor : false;
    }),
  );
  const kept = keepACent(stay, goes, (l) => gifts.get(l.id)!, paysThere);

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
    stay: kept.stay,
    onto: onto ? settleCent(onto.lines, offThere!) : [],
    goes: kept.goes.map((l) => ({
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
