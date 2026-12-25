import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft } from './types';

/*
 * Guest credit after the sale. A bill put on an account is an ordinary sale whose tender is 1050 Owed by guests, so its
 * revenue and sales tax count that day. Paying later only moves money; giving up on it is an expense.
 */

interface GuestCreditBase {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string | null;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
  /** The payment, write-off or payout. */
  readonly id: string;
  readonly amountMinor: number;
  /** 1050 Owed by guests. */
  readonly owedAccountId: string;
}

const entry = (
  b: GuestCreditBase,
  sourceType: string,
  description: string,
  debitAccountId: string,
  creditAccountId = b.owedAccountId,
): JournalEntryDraft => {
  if (!Number.isSafeInteger(b.amountMinor) || b.amountMinor <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'The amount must be whole cents above zero');
  return {
    orgId: b.orgId,
    businessId: b.businessId,
    locationId: b.locationId,
    entryDate: b.entryDate,
    description,
    currency: b.currency,
    sourceType,
    sourceId: b.id,
    lines: [
      { accountId: debitAccountId, debitMinor: b.amountMinor },
      { accountId: creditAccountId, creditMinor: b.amountMinor },
    ],
  };
};

/**
 * A guest pays what they owe: debit the bank, card clearing or the drawer; credit what guests owe. No sale, no tax. The
 * customer is not named: entries stay for good, and a customer's details can be deleted on request.
 */
export const guestCreditPaymentEntry = (
  b: GuestCreditBase & { readonly paidIntoAccountId: string },
): JournalEntryDraft => entry(b, 'guest_credit_payment', 'Guest credit paid', b.paidIntoAccountId);

/** A debt given up: debit Guest credit written off, credit what guests owe. */
export const guestCreditWriteOffEntry = (
  b: GuestCreditBase & { readonly expenseAccountId: string },
): JournalEntryDraft =>
  entry(b, 'guest_credit_write_off', 'Guest credit written off', b.expenseAccountId);

/** A guest in credit gets it back: debit what guests owe (it was below zero), credit the bank or the drawer. */
export const guestCreditPayoutEntry = (
  b: GuestCreditBase & { readonly paidFromAccountId: string },
): JournalEntryDraft =>
  entry(b, 'guest_credit_payout', 'Guest credit paid back', b.owedAccountId, b.paidFromAccountId);
