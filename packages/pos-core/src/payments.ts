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
  type PrintRate,
  type Receipt,
  type ReceiptSettings,
  secondOf,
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

/** Who lets a bill go on an account: nobody who may, a manager, or (staff) only the person who owes it. */
export type CreditApprover = 'none' | 'manager' | 'own';

/**
 * Putting a bill on a customer's account: staff may, within the limit. On hold, over the limit, or with a balance that
 * may be old (the location is offline) it takes a manager. On a staff account it always takes one, who is somebody else,
 * and over the limit or on hold nobody at the till can.
 */
export function checkCredit(
  credit: PosCredit | null,
  amountMinor: number,
  approver: CreditApprover,
): void {
  if (!credit)
    throw conflict(
      'NO_CREDIT_ACCOUNT',
      'This customer has no guest credit account: open one in HQ',
    );
  if (credit.staff) return checkStaffCredit(credit, credit.staff.state, amountMinor, approver);
  const manager = approver === 'manager';
  const problems = creditProblems(credit, amountMinor);
  if (problems.length && !manager)
    throw new PosError(
      403,
      'APPROVAL_REQUIRED',
      `A manager must approve this: ${problems.map((p) => creditProblemText(p, credit)).join(', and ')}`,
    );
}

function checkStaffCredit(
  credit: PosCredit,
  state: 'open' | 'off' | 'left',
  amountMinor: number,
  approver: CreditApprover,
): void {
  if (state === 'off')
    throw conflict('STAFF_CREDIT_OFF', 'Staff credit is off: no bill goes on a staff account');
  if (state === 'left')
    throw conflict('STAFF_LEFT', 'They no longer work here: nothing goes on their account');
  if (credit.hold)
    throw conflict('ON_HOLD', 'This staff account is on hold. It can be taken off hold in HQ');
  if (credit.owedMinor + amountMinor > credit.limitMinor)
    throw conflict('OVER_LIMIT', 'This goes over the limit of their staff account');
  if (approver === 'own') throw ownCredit('approves a bill on');
  if (approver === 'none')
    throw new PosError(
      403,
      'APPROVAL_REQUIRED',
      'A manager must approve every bill on a staff account',
    );
}

/** Nobody approves, settles or changes what they owe themselves. */
export const ownCredit = (does: string): PosError =>
  new PosError(403, 'OWN_CREDIT', `Nobody ${does} their own account: somebody else has to`);

/** Money for a debt: more than is owed is refused wherever the balance is known. */
export function checkDebtPayment(
  amountMinor: number,
  owedMinor: number,
  name: string,
  /** False: whoever takes it may not see what a colleague owes. */
  shown = true,
): void {
  if (amountMinor > owedMinor)
    throw conflict(
      'MORE_THAN_OWED',
      !shown
        ? `That is more than ${name} owes`
        : owedMinor > 0
          ? `${name} owes ${formatMinor(owedMinor)}, not more`
          : `${name} owes nothing`,
    );
}

/** Credit paid back: never more than the guest has. */
export function checkCreditPayout(amountMinor: number, owedMinor: number, name: string): void {
  if (amountMinor > -owedMinor)
    throw conflict(
      'MORE_THAN_CREDIT',
      owedMinor < 0
        ? `${name} has ${formatMinor(-owedMinor)} in credit, not more`
        : `${name} has nothing in credit`,
    );
}

/** What a bill still holds of each kind of money, refunds taken off; tips apart, and accounts by customer. */
export function heldOn(order: Pick<Order, 'payments'>): {
  /** Cash and card, towards the bill. */
  moneyMinor: number;
  /** Tips: always paid in money. */
  tipsMinor: number;
  accounts: Map<string, number>;
} {
  let moneyMinor = 0;
  let tipsMinor = 0;
  const accounts = new Map<string, number>();
  for (const p of order.payments) {
    const sign = p.kind === 'refund' ? -1 : 1;
    if (p.method === 'account' && p.customerId) {
      const n = (p.amountMinor + p.tipMinor) * sign;
      accounts.set(p.customerId, (accounts.get(p.customerId) ?? 0) + n);
    } else {
      moneyMinor += p.amountMinor * sign;
      tipsMinor += p.tipMinor * sign;
    }
  }
  return { moneyMinor, tipsMinor, accounts };
}

/** One way a refund goes back: a payment record of its own, with the lines (or parts of them) it gives back. */
export interface RefundTender {
  readonly method: PaymentMethod;
  /** `account`: whose. */
  readonly customerId: string | null;
  readonly amountMinor: number;
  readonly tipMinor: number;
  readonly parts: readonly RefundPart[];
}

/**
 * Where a refund goes. Nobody gets back more in one way than was paid that way: cash or card first gives back what was
 * paid in money (tips always are), the rest comes off the accounts the bill is on, each up to its share. To guest credit:
 * the accounts only, the one asked for first, never more than they hold, so no guest ends up in credit while another who
 * shared the bill still owes, or while money they paid stays in the till.
 */
export function refundTenders(
  order: Pick<Order, 'payments'>,
  plan: Pick<RefundPlan, 'parts' | 'amountMinor' | 'tipMinor'>,
  to: { method: PaymentMethod; customerId?: string | null | undefined },
): RefundTender[] {
  const { moneyMinor, tipsMinor, accounts } = heldOn(order);
  const { amountMinor, tipMinor } = plan;
  const first = (id: string) => (id === to.customerId ? 1 : 0);
  const owed = [...accounts]
    .filter(([, n]) => n > 0)
    .sort(([a, x], [b, y]) => first(b) - first(a) || y - x || a.localeCompare(b));
  const onAccounts = owed.reduce((n, [, x]) => n + x, 0);
  type Share = Pick<RefundTender, 'method' | 'customerId' | 'amountMinor' | 'tipMinor'>;
  const shares: Share[] = [];
  let left = amountMinor;
  if (to.method === 'account') {
    if (accounts.size === 0 || (to.customerId && !accounts.has(to.customerId)))
      throw conflict('NOT_ON_ACCOUNT', 'Nothing of this bill is on that guest credit account');
    if (tipMinor > 0)
      throw conflict('REFUND_TO_MONEY', 'The tips were paid in money: refund to cash or card');
    if (amountMinor > onAccounts)
      throw conflict(
        'REFUND_TO_MONEY',
        onAccounts > 0
          ? `Only ${formatMinor(onAccounts)} of this bill is on guest credit. Choose cash or card: the rest still goes back to the account`
          : 'What was on guest credit has gone back already: refund to cash or card',
      );
  } else {
    const inMoney = Math.max(0, moneyMinor);
    if (accounts.size > 0 && inMoney + tipMinor === 0)
      throw conflict(
        'REFUND_TO_ACCOUNT',
        tipsMinor > 0
          ? 'Only the tips were paid in money: refund the bill to the account'
          : 'This bill is on guest credit: refund it to the account',
      );
    // Whatever no account holds goes back in money too.
    const share = Math.max(Math.min(left, inMoney), left - onAccounts);
    if (share + tipMinor > 0)
      shares.push({ method: to.method, customerId: null, amountMinor: share, tipMinor });
    left -= share;
  }
  for (const [customerId, held] of owed) {
    const share = Math.min(left, held);
    if (share > 0) shares.push({ method: 'account', customerId, amountMinor: share, tipMinor: 0 });
    left -= share;
  }
  const parts = divideParts(
    plan.parts,
    shares.map((s) => s.amountMinor),
  );
  return shares.map((s, i) => ({ ...s, parts: parts[i]! }));
}

/**
 * The items of a refund divided over amounts that add up to it, in order. An item cut in two shares its net, tax and
 * discount to the cent; its quantity counts on the last piece only.
 */
function divideParts(parts: readonly RefundPart[], amounts: readonly number[]): RefundPart[][] {
  const queue = parts.filter((p) => p.quantity > 0);
  return amounts.map((amount, i) => {
    const mine: RefundPart[] = [];
    const last = i === amounts.length - 1;
    let left = amount;
    while (queue.length > 0) {
      const p = queue[0]!;
      const gross = p.netMinor + p.taxMinor;
      if (last || gross <= left) {
        mine.push(p);
        left -= gross;
        queue.shift();
        continue;
      }
      if (left > 0) {
        const [net, rest] = allocate(money(p.netMinor), [left, gross - left]);
        // Rounding may leave a cent more tax than there is: the net takes it.
        const taxMinor = Math.min(p.taxMinor, Math.max(0, left - net!.amountMinor));
        const netMinor = left - taxMinor;
        const [off] = allocate(money(p.discountMinor), [left, gross - left]);
        const discountMinor = off!.amountMinor;
        mine.push({ line: p.line, quantity: 0, netMinor, taxMinor, discountMinor });
        queue[0] = {
          line: p.line,
          quantity: p.quantity,
          netMinor: rest!.amountMinor + net!.amountMinor - netMinor,
          taxMinor: p.taxMinor - taxMinor,
          discountMinor: p.discountMinor - discountMinor,
        };
      }
      break;
    }
    return mine;
  });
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
  /** The second currency: the rate of the bill's first print (`kept`), else today's. */
  readonly second?: { readonly rate: PrintRate | null; readonly kept: boolean };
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
    delivery: order.delivery ?? null,
    serverName: order.serverName ?? order.openedByName,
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
    second: secondOf(order.totalMinor, place.second?.rate, place.second?.kept ?? false),
    payments: order.payments,
    paidMinor: order.paidMinor,
    tipsMinor: order.tipsMinor,
    refundedMinor: order.refundedMinor,
    refundedTipsMinor: order.refundedTipsMinor,
    balanceMinor: order.balanceMinor,
    footer: settings.footer ?? DEFAULT_RECEIPT_FOOTER,
    logoPhotoId: settings.logoPhotoId,
    copy: order.status === 'paid' && Boolean(order.receiptPrintedAt),
  };
}
