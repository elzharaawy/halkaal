import {
  allocate,
  chargedQuantity,
  discountLabel,
  money,
  type CarriedDiscounts,
  type DiscountLimit,
  type GivenDiscount,
  type LineComp,
  type Order,
  type PosDiscounts,
} from '@tably/domain';
import { badRequest, conflict, PosError } from './errors';

/*
 * Staff discounts. The order of work (docs/promotions-plan.md §2): price x what is charged for, the item's discount, the
 * bill's discount divided over the lines, tax per line. Amounts are always worked out from the bill as it is now, so a %
 * follows it and an amount never leaves nothing to pay.
 */

export interface DiscountLine {
  readonly id: string;
  readonly status: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly comps?: readonly LineComp[] | null | undefined;
  readonly alcohol?: boolean | undefined;
  readonly discount?: GivenDiscount | null | undefined;
  readonly carried?: CarriedDiscounts | null | undefined;
}

export interface LineDiscount {
  /** Off by the item's own discount, and its share of the bill's. */
  readonly itemMinor: number;
  readonly billMinor: number;
}

/** `ppm` of an amount, to the cent, half-even, without floats. */
function share(amountMinor: number, ppm: number): number {
  const x = BigInt(amountMinor) * BigInt(ppm);
  const one = 1_000_000n;
  const half = (x % one) * 2n;
  const down = x / one;
  return Number(half > one || (half === one && down % 2n === 1n) ? down + 1n : down);
}

const raw = (d: Pick<GivenDiscount, 'kind' | 'value'>, base: number) =>
  d.kind === 'percent' ? share(base, d.value) : d.value;
const atMost = (d: Pick<GivenDiscount, 'limit'>, base: number, used = 0) =>
  d.limit ? Math.min(share(base, d.limit.ppm), Math.max(0, d.limit.maxMinor - used)) : Infinity;

/**
 * What each discount a line brought along comes to now: less when fewer are charged for than when it was worked out, never
 * more (docs/phase-10-plan.md §4).
 */
export function carriedNow(line: DiscountLine) {
  const charged = line.status === 'void' ? 0 : chargedQuantity(line);
  return (line.carried?.shares ?? []).map((s) => ({
    ...s,
    amountMinor: Math.floor((s.amountMinor * Math.min(charged, s.quantity)) / s.quantity),
  }));
}
const sumOf = (
  shares: readonly { on: 'bill' | 'item'; amountMinor: number; given: GivenDiscount }[],
  on: 'bill' | 'item',
  byStaff = false,
) =>
  shares.reduce((n, s) => n + (s.on === on && (!byStaff || s.given.limit) ? s.amountMinor : 0), 0);

/** A line without the discounts it brought: those of whole bills (one is given anew, or taken off), or its own. */
export function withoutCarried(
  line: Pick<DiscountLine, 'carried'>,
  on: 'bill' | 'item',
): CarriedDiscounts | null {
  if (!line.carried) return null;
  const shares = line.carried.shares.filter((s) => s.on !== on);
  const apart = on === 'bill' ? false : line.carried.apart;
  return apart || shares.length > 0 ? { apart, shares } : null;
}

/** What each line has off whatever bill it is on: its own discount, and what it brought. */
const rowsOf = (lines: readonly DiscountLine[]) =>
  lines
    .filter((l) => l.status !== 'void')
    .map((l) => {
      const base = l.unitPriceMinor * chargedQuantity(l);
      const d = l.discount;
      const brought = carriedNow(l);
      const broughtItem = Math.min(base, sumOf(brought, 'item'));
      const own =
        d && base > 0
          ? Math.max(0, Math.min(raw(d, base), atMost(d, base), base - broughtItem - 1))
          : 0;
      const itemMinor = own + broughtItem;
      return {
        l,
        itemMinor,
        staffMinor: (d?.limit ? own : 0) + sumOf(brought, 'item', true),
        broughtMinor: Math.min(base - itemMinor, sumOf(brought, 'bill')),
        left: base - itemMinor,
      };
    });

/**
 * Moved items brought a cent too much for a bill of their own (the others were voided or given free since): something is
 * always left to pay, and this line keeps it. That depends on what else is on the bill, so a move writes it down.
 */
function centKeeper(rows: ReturnType<typeof rowsOf>) {
  const last = rows.findLast((r) => r.broughtMinor > 0);
  return last && rows.every((r) => r.broughtMinor === r.left) ? last : undefined;
}
export const keepsLastCent = (lines: readonly DiscountLine[]): string | null =>
  centKeeper(rowsOf(lines))?.l.id ?? null;

/** What lines have off by themselves, without the discount of a bill they are on and without its last cent. */
export const offAlone = (lines: readonly DiscountLine[]): Map<string, LineDiscount> =>
  new Map(
    rowsOf(lines).map((r) => [r.l.id, { itemMinor: r.itemMinor, billMinor: r.broughtMinor }]),
  );

/**
 * What each line has off. A line or bill always keeps at least a cent, and what staff gave without a manager never
 * grows past their limit when the bill does. A line that came from another bill has what it brought, and no share in the
 * discount of the bill it is on now.
 */
export function discountsOf(
  lines: readonly DiscountLine[],
  bill: GivenDiscount | null | undefined,
): Map<string, LineDiscount> {
  const rows = rowsOf(lines);
  const last = centKeeper(rows);
  if (last) last.broughtMinor -= 1;
  const shares = new Map<string, number>();
  if (bill) {
    const own = rows.filter((r) => !r.l.carried?.apart);
    const on = own.filter((r) => r.left > 0 && (bill.includesAlcohol || !r.l.alcohol));
    const base = on.reduce((n, r) => n + r.left, 0);
    const all = own.reduce((n, r) => n + r.left, 0);
    const byStaff = own.reduce((n, r) => n + r.staffMinor, 0);
    const off = Math.max(0, Math.min(raw(bill, base), atMost(bill, base, byStaff), base, all - 1));
    if (off > 0)
      allocate(
        money(off),
        on.map((r) => r.left),
      ).forEach((m, i) => shares.set(on[i]!.l.id, m.amountMinor));
  }
  return new Map(
    rows.map((r) => [
      r.l.id,
      { itemMinor: r.itemMinor, billMinor: r.broughtMinor + (shares.get(r.l.id) ?? 0) },
    ]),
  );
}

/** One line's discounts apart: its own, what it brought, and its share in the bill's. They add up to `off`. */
export function discountParts(line: DiscountLine, off: LineDiscount) {
  let itemLeft = off.itemMinor;
  let billLeft = off.billMinor;
  const brought = carriedNow(line).map((s) => {
    const amountMinor = Math.min(s.amountMinor, s.on === 'item' ? itemLeft : billLeft);
    if (s.on === 'item') itemLeft -= amountMinor;
    else billLeft -= amountMinor;
    return { ...s, amountMinor };
  });
  return { brought, ownMinor: itemLeft, billMinor: billLeft };
}

/** Everything off a bill, item by item and as a whole, for the receipt, the order panel and the reports. */
export function discountRows(order: Pick<Order, 'lines' | 'discount'>) {
  type Line = Order['lines'][number];
  const rows = new Map<
    string,
    {
      given: GivenDiscount;
      /** Null: the whole bill's. */
      line: Line | null;
      label: string;
      amountMinor: number;
    }
  >();
  const add = (given: GivenDiscount, line: Line | null, amountMinor: number) => {
    if (amountMinor <= 0) return;
    const row = rows.get(given.id);
    if (row) row.amountMinor += amountMinor;
    else rows.set(given.id, { given, line, label: discountLabel(given), amountMinor });
  };
  const live = order.lines
    .filter((l) => l.status !== 'void')
    .map((l) => {
      const billMinor = l.billDiscountMinor ?? 0;
      return {
        l,
        parts: discountParts(l, { itemMinor: (l.discountMinor ?? 0) - billMinor, billMinor }),
      };
    });
  for (const { l, parts } of live) {
    if (l.discount) add(l.discount, l, parts.ownMinor);
    for (const s of parts.brought) if (s.on === 'item') add(s.given, l, s.amountMinor);
  }
  for (const { parts } of live) {
    if (order.discount) add(order.discount, null, parts.billMinor);
    for (const s of parts.brought) if (s.on === 'bill') add(s.given, null, s.amountMinor);
  }
  return [...rows.values()];
}

/** The discount asked for, as the list has it; one typed by hand has no id. */
export function findDiscount(
  menu: { discounts?: PosDiscounts | null | undefined },
  wanted: { discountId: string | null; kind: GivenDiscount['kind']; value: number },
  otherName: string,
): Pick<GivenDiscount, 'discountId' | 'name' | 'kind' | 'value' | 'includesAlcohol'> {
  const { discountId, kind, value } = wanted;
  if (discountId === null)
    return { discountId, name: otherName, kind, value, includesAlcohol: true };
  const d = menu.discounts?.list.find((x) => x.id === discountId);
  if (!d || d.kind !== kind || d.value !== value)
    throw conflict('DISCOUNT_CHANGED', 'That discount was changed or ended in HQ. Choose again.');
  return { discountId, name: d.name, kind, value, includesAlcohol: d.includesAlcohol };
}

export interface DiscountPlan {
  /** The line it goes on, or null for the bill. */
  readonly lineId: string | null;
  readonly given: GivenDiscount;
  /** What it takes off now, before tax. */
  readonly amountMinor: number;
}

/**
 * Check a discount and work out what it comes to. `by.manager`: someone with `orders:discount` gives it, or a manager's
 * PIN was right; otherwise it must stay within `limit`, or the answer is 403 `APPROVAL_REQUIRED`. A discount already there
 * is replaced: one per item and one per bill; the caller takes off what lines brought (`withoutCarried`). More than staff may give, or typed by hand, needs a reason too.
 */
export function planDiscount(
  order: {
    lines: readonly DiscountLine[];
    discount?: GivenDiscount | null | undefined;
    hasPayments: boolean;
    billRequested: boolean;
  },
  lineId: string | null,
  wanted: Pick<GivenDiscount, 'discountId' | 'name' | 'kind' | 'value' | 'includesAlcohol'> &
    Pick<GivenDiscount, 'id' | 'reason' | 'at' | 'byName' | 'approvedByName'>,
  by: { manager: boolean; limit: DiscountLimit },
): DiscountPlan {
  if (lineId === null && order.hasPayments)
    throw conflict(
      'HAS_PAYMENTS',
      'This bill has payments: the whole bill can have no new discount',
    );
  const line = lineId === null ? null : order.lines.find((l) => l.id === lineId);
  if (line === undefined) throw badRequest('UNKNOWN_LINE', 'That item is not on this bill');
  if (line) {
    if (line.status === 'void') throw conflict('LINE_VOID', 'That line is void');
    if (line.status === 'pending')
      throw conflict('LINE_PENDING', 'Send the item to the kitchen before giving a discount on it');
    if (line.alcohol && !wanted.includesAlcohol)
      throw conflict('NO_ALCOHOL', `${wanted.name} does not count for alcohol`);
  }
  const given: GivenDiscount = {
    ...wanted,
    limit: by.manager ? null : by.limit,
    afterBill: order.billRequested,
  };
  const withIt = (d: GivenDiscount) => {
    const lines = line
      ? order.lines.map((l) =>
          l.id === line.id ? { ...l, discount: d, carried: withoutCarried(l, 'item') } : l,
        )
      : order.lines.map((l) => ({ ...l, carried: withoutCarried(l, 'bill') }));
    const bill = line ? order.discount : d;
    const off = discountsOf(lines, bill);
    const amountMinor = line
      ? off.get(line.id)!.itemMinor
      : [...off.values()].reduce((n, x) => n + x.billMinor, 0);
    return { lines, bill, off, amountMinor };
  };
  // Without the limit, to see whether it is more than staff may give.
  const free = withIt({ ...given, limit: null });
  if (free.amountMinor <= 0)
    throw conflict('NOTHING_TO_DISCOUNT', 'There is nothing on this bill this discount counts for');
  const base = line
    ? line.unitPriceMinor * chargedQuantity(line)
    : order.lines
        .filter((l) => l.status !== 'void' && (wanted.includesAlcohol || !l.alcohol))
        .reduce(
          (n, l) =>
            n + l.unitPriceMinor * chargedQuantity(l) - (free.off.get(l.id)?.itemMinor ?? 0),
          0,
        );
  if (wanted.kind === 'amount' && wanted.value >= base)
    throw conflict('DISCOUNT_TOO_LARGE', 'That would leave nothing to pay: use Give free instead');
  const { limit } = by;
  // Everything staff gave on this bill counts together.
  const menuTotal = order.lines
    .filter((l) => l.status !== 'void')
    .reduce((n, l) => n + l.unitPriceMinor * chargedQuantity(l), 0);
  let staff = free.amountMinor;
  for (const l of free.lines) {
    const off = free.off.get(l.id);
    if (!off) continue;
    const parts = discountParts(l, off);
    if (l.id !== lineId && l.discount?.limit) staff += parts.ownMinor;
    if (line && free.bill?.limit) staff += parts.billMinor;
    staff += sumOf(parts.brought, 'item', true) + sumOf(parts.brought, 'bill', true);
  }
  const tooMuch =
    wanted.discountId === null ||
    free.amountMinor > share(base, limit.ppm) ||
    (wanted.kind === 'percent' && wanted.value > limit.ppm) ||
    staff > limit.maxMinor ||
    staff > share(menuTotal, limit.ppm);
  if (tooMuch && !by.manager)
    throw new PosError(
      403,
      'APPROVAL_REQUIRED',
      'That is more than staff may give: a manager must approve it',
    );
  if (tooMuch && !wanted.reason?.trim())
    throw badRequest('REASON_REQUIRED', 'Say why: this is more than staff may give');
  return { lineId, given, amountMinor: withIt(given).amountMinor };
}

/** Taking a discount off again: there must be one, and nobody has paid a share of the lower bill yet. */
export function checkRemoveDiscount(
  order: {
    lines: readonly DiscountLine[];
    discount?: GivenDiscount | null | undefined;
    hasPayments: boolean;
  },
  lineId: string | null,
): void {
  if (order.hasPayments)
    throw conflict('HAS_PAYMENTS', 'Someone has already paid: the discount stays on this bill');
  const line = order.lines.find((l) => l.id === lineId);
  const brought = (l: DiscountLine, on: 'bill' | 'item') =>
    l.carried?.shares.some((s) => s.on === on);
  const there =
    lineId === null
      ? order.discount || order.lines.some((l) => l.status !== 'void' && brought(l, 'bill'))
      : line && (line.discount || brought(line, 'item'));
  if (!there) throw conflict('NO_DISCOUNT', 'There is no discount there');
}
