import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft, JournalLineDraft } from './types';

/*
 * Money on its way to (or out of) the bank (docs/phase-5-plan.md slice 7). Two accounts it passes through:
 * 1010 card clearing (card sales until the processor pays) and 1020 cash in transit (cash that left a closed drawer
 * until it is deposited). Each returns to zero once everything is paid out or deposited (invariant 7).
 */

interface BankBase {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string | null;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
}

const cents = (n: number, what: string, min = 1) => {
  if (!Number.isSafeInteger(n) || n < min)
    throw new LedgerError('INVALID_AMOUNT', `${what} must be whole cents of ${min} or more`);
  return n;
};

const draft = (
  b: BankBase,
  description: string,
  sourceType: string,
  sourceId: string,
  lines: JournalLineDraft[],
): JournalEntryDraft => ({
  orgId: b.orgId,
  businessId: b.businessId,
  locationId: b.locationId,
  entryDate: b.entryDate,
  description,
  currency: b.currency,
  sourceType,
  sourceId,
  lines,
});

export interface ShiftTakingsInput extends BankBase {
  readonly shiftId: string;
  readonly drawerName: string;
  /** From cash on hand to cash in transit; below zero, the other way (`drawerHandover`). */
  readonly amountMinor: number;
  readonly cashAccountId: string;
  readonly transitAccountId: string;
}

export interface DrawerHandoverInput {
  /** What was counted at close, and the float the shift started with (which stays for the next one). */
  readonly countedMinor: number;
  readonly floatMinor: number;
  /** The location's cash in transit just before the close. */
  readonly inTransitMinor: number;
  /** What this shift put in the drawer as cash in: it was taken from cash in transit. */
  readonly paidInMinor: number;
}

/**
 * What a closing drawer moves from cash on hand to cash in transit: its takings (counted less float), so the shift
 * leaves nothing in cash on hand. A drawer that ends below its float is topped up from the cash that is waiting, and
 * only as far as that goes: **cash waiting for the bank is never less than nothing**, the rest stays as a shortage in
 * cash on hand. Change brought from the safe while nothing was waiting is settled when its shift closes; a balance
 * that was below zero before the shift (closes before 2026-12-25) is made good.
 */
export function drawerHandover(input: DrawerHandoverInput): number {
  const takings =
    cents(input.countedMinor, 'The count', 0) - cents(input.floatMinor, 'The float', 0);
  const paidIn = cents(input.paidInMinor, 'Cash in', 0);
  const beforeShift = Math.max(0, input.inTransitMinor + paidIn);
  const after = Math.max(0, beforeShift - paidIn + takings);
  return after - input.inTransitMinor;
}

/** A closed drawer hands over what `drawerHandover` says; nothing to move posts nothing (null). */
export function shiftTakingsEntry(input: ShiftTakingsInput): JournalEntryDraft | null {
  const amount = input.amountMinor;
  if (amount === 0) return null;
  cents(Math.abs(amount), 'The takings');
  const [debit, credit] =
    amount > 0
      ? [input.transitAccountId, input.cashAccountId]
      : [input.cashAccountId, input.transitAccountId];
  return draft(input, `${input.drawerName} takings at close`, 'shift_takings', input.shiftId, [
    { accountId: debit, debitMinor: Math.abs(amount) },
    { accountId: credit, creditMinor: Math.abs(amount) },
  ]);
}

export interface DepositInput extends BankBase {
  readonly depositId: string;
  readonly amountMinor: number;
  readonly slipNumber?: string | null;
  readonly bankAccountId: string;
  readonly transitAccountId: string;
}

/** Cash taken to the bank: debit the bank, credit cash in transit. */
export function depositEntry(input: DepositInput): JournalEntryDraft {
  const amount = cents(input.amountMinor, 'A deposit');
  return draft(
    input,
    `Cash deposit${input.slipNumber ? ` (slip ${input.slipNumber})` : ''}`,
    'bank_deposit',
    input.depositId,
    [
      { accountId: input.bankAccountId, debitMinor: amount },
      { accountId: input.transitAccountId, creditMinor: amount },
    ],
  );
}

export interface CardSettlementInput extends BankBase {
  readonly settlementId: string;
  /** Card sales paid out, before fees. */
  readonly grossMinor: number;
  readonly feesMinor: number;
  readonly reference?: string | null;
  readonly bankAccountId: string;
  readonly feesAccountId: string;
  readonly clearingAccountId: string;
}

/** The processor's payout: debit the bank with what arrived and card fees with the rest, credit card clearing. */
export function cardSettlementEntry(input: CardSettlementInput): JournalEntryDraft {
  const gross = cents(input.grossMinor, 'A payout');
  const fees = cents(input.feesMinor, 'Fees', 0);
  if (fees > gross) throw new LedgerError('INVALID_AMOUNT', 'Fees cannot be more than the payout');
  return draft(
    input,
    `Card payout${input.reference ? ` ${input.reference}` : ''}`,
    'card_settlement',
    input.settlementId,
    [
      ...(gross > fees ? [{ accountId: input.bankAccountId, debitMinor: gross - fees }] : []),
      ...(fees > 0 ? [{ accountId: input.feesAccountId, debitMinor: fees }] : []),
      { accountId: input.clearingAccountId, creditMinor: gross },
    ],
  );
}

export interface SalesTaxPaymentInput extends BankBase {
  readonly paymentId: string;
  readonly amountMinor: number;
  /** "November 2026" */
  readonly periodLabel: string;
  readonly taxAccountId: string;
  readonly bankAccountId: string;
}

/** Sales tax paid to the state: debit sales tax payable, credit the bank. */
export function salesTaxPaymentEntry(input: SalesTaxPaymentInput): JournalEntryDraft {
  const amount = cents(input.amountMinor, 'A tax payment');
  return draft(input, `Sales tax for ${input.periodLabel}`, 'tax_payment', input.paymentId, [
    { accountId: input.taxAccountId, debitMinor: amount },
    { accountId: input.bankAccountId, creditMinor: amount },
  ]);
}

export interface TipPayoutInput extends BankBase {
  readonly payoutId: string;
  readonly amountMinor: number;
  readonly staffName: string;
  readonly tipsAccountId: string;
  /** Cash on hand (from the drawer) or the bank. */
  readonly paidFromAccountId: string;
}

/** Tips handed to the person who earned them: debit tips payable. Never an expense: the tips were not ours. */
export function tipPayoutEntry(input: TipPayoutInput): JournalEntryDraft {
  const amount = cents(input.amountMinor, 'A tip payout');
  return draft(input, `Tips paid to ${input.staffName}`, 'tip_payout', input.payoutId, [
    { accountId: input.tipsAccountId, debitMinor: amount },
    { accountId: input.paidFromAccountId, creditMinor: amount },
  ]);
}

export interface DayAmount {
  readonly day: string;
  readonly amountMinor: number;
}

/**
 * The days a clearing account is still waiting for: what was settled (and any day that ended negative) pays the
 * oldest days first. The rest adds up to the account's balance, or is empty when nothing is outstanding.
 */
export function openDays(days: readonly DayAmount[], settledMinor: number): DayAmount[] {
  let pool = settledMinor - days.reduce((s, d) => s + Math.min(d.amountMinor, 0), 0);
  const out: DayAmount[] = [];
  for (const d of [...days].sort((a, b) => a.day.localeCompare(b.day))) {
    if (d.amountMinor <= 0) continue;
    const paid = Math.min(pool, d.amountMinor);
    pool -= paid;
    if (d.amountMinor > paid) out.push({ day: d.day, amountMinor: d.amountMinor - paid });
  }
  return out;
}
