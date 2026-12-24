import {
  allocate,
  chargedQuantity,
  compedQuantity,
  computeTax,
  creditProblems,
  creditProblemText,
  DEFAULT_RECEIPT_FOOTER,
  DEFAULT_RECEIPT_SETTINGS,
  formatMinor,
  menuSubtotal,
  money,
  type Order,
  type OrderLine,
  type PaymentMethod,
  type PosCredit,
  type Receipt,
  type ReceiptSettings,
  type TakePayment,
} from '@tably/domain';
import { discountRows } from './discounts';
import { badRequest, conflict, PosError } from './errors';

export interface PaymentPlan {
  /** Cash: what is handed back. Card: 0. */
  readonly changeMinor: number;
  /** The payment settles the bill: the order becomes paid and the sale is posted. */
  readonly closesOrder: boolean;
}

/**
 * Check a payment against the order: everything sent, something left to pay, no more than the balance,
 * cash covers amount + tip, and a split part (label) is paid only once.
 */
export function checkPayment(order: Order, input: TakePayment): PaymentPlan {
  if (order.pendingCount > 0)
    throw conflict('UNSENT_ITEMS', 'Send or remove the new items before taking payment');
  if (order.balanceMinor <= 0) throw conflict('NOTHING_TO_PAY', 'There is nothing to pay');
  if (input.amountMinor > order.balanceMinor)
    throw conflict('MORE_THAN_DUE', `Only ${formatMinor(order.balanceMinor)} is left to pay`);
  if (input.method === 'cash' && input.tenderedMinor < input.amountMinor + input.tipMinor)
    throw badRequest('NOT_ENOUGH_CASH', 'Cash handed over must cover the amount and the tip');
  const label = input.label ?? null;
  if (label && order.payments.some((p) => p.kind === 'payment' && p.label === label))
    throw conflict('PART_PAID', `${label} is already paid`);
  return {
    changeMinor:
      input.method === 'cash' ? input.tenderedMinor - input.amountMinor - input.tipMinor : 0,
    closesOrder: input.amountMinor === order.balanceMinor,
  };
}

/**
 * Putting a bill on a customer's account: staff may, within the limit. On hold, over the limit, or with a balance that
 * may be old (the location is offline) it takes a manager.
 */
export function checkCredit(credit: PosCredit | null, amountMinor: number, manager: boolean): void {
  if (!credit)
    throw conflict(
      'NO_CREDIT_ACCOUNT',
      'This customer has no guest credit account: open one in HQ',
    );
  const problems = creditProblems(credit, amountMinor);
  if (problems.length && !manager)
    throw new PosError(
      403,
      'APPROVAL_REQUIRED',
      `A manager must approve this: ${problems.map((p) => creditProblemText(p, credit)).join(', and ')}`,
    );
}

/** What a bill holds of each kind of money, tips included and refunds taken off; accounts apart, by customer. */
export function heldOn(order: Pick<Order, 'payments'>): {
  moneyMinor: number;
  accounts: Map<string, number>;
} {
  let moneyMinor = 0;
  const accounts = new Map<string, number>();
  for (const p of order.payments) {
    const n = (p.amountMinor + p.tipMinor) * (p.kind === 'refund' ? -1 : 1);
    if (p.method === 'account' && p.customerId)
      accounts.set(p.customerId, (accounts.get(p.customerId) ?? 0) + n);
    else moneyMinor += n;
  }
  return { moneyMinor, accounts };
}

/**
 * Where a refund goes. Cash or card gives back no more than was paid that way: what is on an account was never paid here,
 * so it goes back to the account (all of a refund may: the guest is then in credit). Returns whose account it is.
 */
export function refundTarget(
  order: Pick<Order, 'payments'>,
  method: PaymentMethod,
  amountMinor: number,
): string | null {
  const { moneyMinor, accounts } = heldOn(order);
  if (method === 'account') {
    const [most] = [...accounts].sort((a, b) => b[1] - a[1]);
    if (!most) throw conflict('NOT_ON_ACCOUNT', 'Nothing of this bill is on guest credit');
    return most[0];
  }
  if (accounts.size > 0 && amountMinor > moneyMinor)
    throw conflict(
      'REFUND_TO_ACCOUNT',
      moneyMinor > 0
        ? `Only ${formatMinor(moneyMinor)} of this bill was paid in money. Refund this to guest credit instead`
        : 'This bill is on guest credit: refund it to the account',
    );
  return null;
}

export interface RefundPart {
  readonly line: OrderLine;
  readonly quantity: number;
  readonly netMinor: number;
  readonly taxMinor: number;
  /** Its share of the line's discounts: no longer given. */
  readonly discountMinor: number;
}

export interface RefundedSoFar {
  readonly netMinor: number;
  readonly taxMinor: number;
  readonly discountMinor?: number;
}

export interface RefundPlan {
  readonly parts: readonly RefundPart[];
  /** Given back towards the bill (net + tax of the parts). */
  readonly amountMinor: number;
  readonly tipMinor: number;
  /** Nothing is left to refund afterwards. */
  readonly full: boolean;
  readonly label: 'Full refund' | 'Items';
}

/** How many of a line can still be refunded: what was charged for and not given back yet. */
export const refundable = (l: OrderLine) => chargedQuantity(l) - l.refundedQuantity;

/**
 * What `quantity` more of a line comes to, before tax: an amount of the line divided over the ones charged for, those not
 * given back yet, so a discounted line gives back what the guest paid for each and never the menu price.
 */
export function shareOf(line: OrderLine, amountMinor: number, quantity: number): number {
  const ones = chargedQuantity(line);
  if (ones === 0 || amountMinor === 0) return 0;
  return allocate(
    money(amountMinor),
    Array.from({ length: ones }, () => 1),
  )
    .slice(line.refundedQuantity, line.refundedQuantity + quantity)
    .reduce((n, m) => n + m.amountMinor, 0);
}

/**
 * Work out a refund: the lines and quantities asked for (or everything left), never more than is left
 * of a line; the last of a line gives back exactly what is left of its net and tax, so refunds never
 * exceed what was paid. Tips go back only with a full refund.
 */
export function planRefund(
  order: Order,
  input: {
    lines?: readonly { lineId: string; quantity: number }[] | undefined;
    includeTips?: boolean | undefined;
  },
  /** Net, tax and discount already refunded, per line id. */
  prior: ReadonlyMap<string, RefundedSoFar> = new Map(),
): RefundPlan {
  if (order.status !== 'paid') throw conflict('NOT_PAID', 'Only a paid bill can be refunded');
  const live = order.lines.filter((l) => l.status !== 'void');
  const wanted =
    input.lines ??
    live.filter((l) => refundable(l) > 0).map((l) => ({ lineId: l.id, quantity: refundable(l) }));
  if (new Set(wanted.map((w) => w.lineId)).size !== wanted.length)
    throw badRequest('DUPLICATE_LINE', 'List each line once');

  const parts = wanted.map((w): RefundPart => {
    const line = live.find((l) => l.id === w.lineId);
    if (!line) throw badRequest('UNKNOWN_LINE', 'That item is not on this bill');
    const remaining = refundable(line);
    if (w.quantity > remaining)
      throw conflict(
        'ALREADY_REFUNDED',
        remaining === 0
          ? line.refundedQuantity === 0
            ? `${line.name} was free: there is nothing to give back`
            : `${line.name} has already been refunded`
          : `Only ${remaining} × ${line.name} can still be refunded`,
      );
    const before: RefundedSoFar = prior.get(line.id) ?? { netMinor: 0, taxMinor: 0 };
    const all = w.quantity === remaining;
    const netMinor = all
      ? line.netMinor - before.netMinor
      : shareOf(line, line.netMinor, w.quantity);
    const off = line.discountMinor ?? 0;
    const discountMinor = all ? off - (before.discountMinor ?? 0) : shareOf(line, off, w.quantity);
    const taxMinor = all
      ? line.taxMinor - before.taxMinor
      : Math.min(computeTax(netMinor, line.taxRatePpm).taxMinor, line.taxMinor - before.taxMinor);
    return { line, quantity: w.quantity, netMinor, taxMinor, discountMinor };
  });
  const full = live.every((l) => {
    const p = parts.find((x) => x.line.id === l.id);
    return refundable(l) - (p?.quantity ?? 0) === 0;
  });
  if (input.includeTips && !full)
    throw badRequest('TIPS_FULL_REFUND_ONLY', 'Tips can only be given back with a full refund');
  const amountMinor = parts.reduce((s, p) => s + p.netMinor + p.taxMinor, 0);
  if (amountMinor <= 0) throw conflict('NOTHING_TO_REFUND', 'There is nothing left to refund');
  return {
    parts,
    amountMinor,
    tipMinor: input.includeTips ? order.tipsMinor - order.refundedTipsMinor : 0,
    full,
    label: full && !input.lines ? 'Full refund' : 'Items',
  };
}

/** Who prints the receipt: the business and the location. */
export interface ReceiptPlace {
  readonly businessName: string;
  readonly legalName: string | null;
  readonly taxNumber: string | null;
  readonly locationName: string;
  /** First line, then city and postcode. */
  readonly address: readonly string[];
  readonly timezone: string;
  /** Settings > Receipts; left out (an old copy on a Relay): the defaults. */
  readonly settings?: ReceiptSettings | null;
}

/** The receipt: lines before tax, tax per rate, total, payments, tips and refunds. */
export function receiptOf(order: Order, place: ReceiptPlace): Receipt {
  const live = order.lines.filter((l) => l.status !== 'void');
  const settings = place.settings ?? DEFAULT_RECEIPT_SETTINGS;
  const taxes = new Map<number, number>();
  for (const l of live) taxes.set(l.taxRatePpm, (taxes.get(l.taxRatePpm) ?? 0) + l.taxMinor);
  return {
    businessName: place.businessName,
    legalName: place.legalName,
    taxNumber: settings.showTaxNumber ? place.taxNumber : null,
    locationName: place.locationName,
    address: settings.showAddress ? [...place.address] : [],
    orderNumber: order.orderNumber,
    tableName: order.tableName,
    orderType: order.type,
    serverName: order.openedByName,
    openedAt: order.openedAt,
    closedAt: order.closedAt,
    timezone: place.timezone,
    lines: live.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      modifiers: l.modifiers.map((m) => m.name),
      netMinor: l.netMinor + (l.discountMinor ?? 0),
      complimentary: compedQuantity(l),
    })),
    discounts: discountRows(order).map((d) => ({
      label: d.line ? `${d.label}, ${d.line.name}` : d.label,
      amountMinor: d.amountMinor,
    })),
    subtotalMinor: menuSubtotal(order),
    taxes: [...taxes]
      .sort(([a], [b]) => b - a)
      .map(([ratePpm, taxMinor]) => ({ ratePpm, taxMinor })),
    totalMinor: order.totalMinor,
    payments: order.payments,
    paidMinor: order.paidMinor,
    tipsMinor: order.tipsMinor,
    refundedMinor: order.refundedMinor,
    refundedTipsMinor: order.refundedTipsMinor,
    balanceMinor: order.balanceMinor,
    footer: settings.footer ?? DEFAULT_RECEIPT_FOOTER,
    logoPhotoId: settings.logoPhotoId,
  };
}
