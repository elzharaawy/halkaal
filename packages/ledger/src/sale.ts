import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft, JournalLineDraft } from './types';

/** One order line as the ledger sees it: what was sold, before tax, and the tax on it. */
export interface SaleLine {
  /** Revenue account the sale posts to (from the menu category). */
  readonly revenueAccountId: string;
  /** What the guest pays before tax: after any discount. */
  readonly netMinor: number;
  readonly taxMinor: number;
  /** What was taken off it: the sale is credited in full and this is debited to `discountAccountId`. */
  readonly discountMinor?: number;
}

/** Money received, into a cash or card clearing account. */
export interface SaleTender {
  readonly accountId: string;
  readonly amountMinor: number;
}

export interface SaleInput {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId?: string | null;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
  readonly orderId: string;
  readonly orderLabel: string;
  /** Liability account tax is collected into (sales tax payable). */
  readonly taxAccountId: string;
  /** Discounts given (4900): lowers sales, so it is debited. Needed when a line has a discount. */
  readonly discountAccountId?: string;
  readonly lines: readonly SaleLine[];
  readonly tenders: readonly SaleTender[];
  /**
   * Tips taken with the payments: held for staff in a liability account (tips payable), never sales.
   * Tenders then add up to the sale total plus the tips.
   */
  readonly tips?: { readonly accountId: string; readonly amountMinor: number };
}

/**
 * The journal entry for a paid sale: debit what was received, credit sales (net, per revenue account)
 * and sales tax payable. The caller works out net and tax per line with `computeTax`, so the entry always
 * balances to the cent (gross = net + tax per line). Tenders must add up to the sale total.
 */
export function saleEntry(input: SaleInput): JournalEntryDraft {
  if (input.lines.reduce((n, l) => n + l.netMinor + l.taxMinor, 0) <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'There is nothing to post for a zero sale');
  return tenderedEntry(input);
}

/** Tenders against sales, tax and tips. A refund may be of a tip alone; a sale never is. */
function tenderedEntry(input: SaleInput): JournalEntryDraft {
  const revenue = new Map<string, number>();
  let tax = 0;
  let discounts = 0;
  let gross = 0;
  for (const line of input.lines) {
    if (!Number.isSafeInteger(line.netMinor) || !Number.isSafeInteger(line.taxMinor))
      throw new LedgerError('INVALID_AMOUNT', 'Sale lines need integer amounts');
    if (line.netMinor < 0 || line.taxMinor < 0)
      throw new LedgerError('INVALID_AMOUNT', 'Sale lines cannot be negative');
    const off = line.discountMinor ?? 0;
    if (!Number.isSafeInteger(off) || off < 0)
      throw new LedgerError('INVALID_AMOUNT', 'A discount must be a non-negative integer amount');
    revenue.set(
      line.revenueAccountId,
      (revenue.get(line.revenueAccountId) ?? 0) + line.netMinor + off,
    );
    discounts += off;
    tax += line.taxMinor;
    gross += line.netMinor + line.taxMinor;
  }
  const received = input.tenders.reduce((s, t) => s + t.amountMinor, 0);
  const tips = input.tips?.amountMinor ?? 0;
  if (!Number.isSafeInteger(tips) || tips < 0)
    throw new LedgerError('INVALID_AMOUNT', 'Tips must be a non-negative integer amount');
  if (gross + tips <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'There is nothing to post for a zero sale');
  if (received !== gross + tips)
    throw new LedgerError(
      'UNBALANCED',
      tips
        ? `Payments (${received}) must equal the sale total (${gross}) plus tips (${tips})`
        : `Payments (${received}) must equal the sale total (${gross})`,
    );

  if (discounts > 0 && !input.discountAccountId)
    throw new LedgerError('INVALID_AMOUNT', 'A discounted sale needs the discounts account');

  const lines: JournalLineDraft[] = [];
  for (const t of input.tenders) {
    if (t.amountMinor > 0) lines.push({ accountId: t.accountId, debitMinor: t.amountMinor });
  }
  if (discounts > 0) lines.push({ accountId: input.discountAccountId!, debitMinor: discounts });
  for (const [accountId, net] of revenue) {
    if (net > 0) lines.push({ accountId, creditMinor: net });
  }
  if (tax > 0) lines.push({ accountId: input.taxAccountId, creditMinor: tax });
  if (tips > 0) lines.push({ accountId: input.tips!.accountId, creditMinor: tips });

  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Sale ${input.orderLabel}`,
    currency: input.currency,
    sourceType: 'order',
    sourceId: input.orderId,
    lines,
  };
}

export interface RefundInput extends Omit<SaleInput, 'orderLabel'> {
  readonly refundId: string;
  readonly refundLabel: string;
}

/**
 * The reversing entry for money given back: the mirror of a sale. Debit sales (per revenue account),
 * sales tax payable and tips payable; credit what paid it out (cash drawer or card clearing).
 * Built like saleEntry so it balances under the same rules.
 */
export function refundEntry(input: RefundInput): JournalEntryDraft {
  const sale = tenderedEntry({ ...input, orderLabel: input.refundLabel });
  return {
    ...sale,
    description: `Refund ${input.refundLabel}`,
    sourceType: 'refund',
    sourceId: input.refundId,
    lines: sale.lines.map((l) => ({
      accountId: l.accountId,
      ...(l.creditMinor ? { debitMinor: l.creditMinor } : {}),
      ...(l.debitMinor ? { creditMinor: l.debitMinor } : {}),
    })),
  };
}
