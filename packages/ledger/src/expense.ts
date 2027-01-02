import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import { reversalOf } from './post';
import type { JournalEntryDraft, PostedJournalEntry } from './types';

export interface ExpenseInput {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
  readonly expenseId: string;
  readonly amountMinor: number;
  /** What it was for: the note, else the category's name. */
  readonly description: string;
  readonly expenseAccountId: string;
  /** 1100 bank, or 1000 cash on hand when paid from the drawer. */
  readonly paidFromAccountId: string;
}

/** An expense paid: debit its account, credit the bank or the drawer. */
export function expenseEntry(input: ExpenseInput): JournalEntryDraft {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'Expenses are whole cents above zero');
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId,
    entryDate: input.entryDate,
    description: `Expense: ${input.description}`,
    currency: input.currency,
    sourceType: 'expense',
    sourceId: input.expenseId,
    lines: [
      { accountId: input.expenseAccountId, debitMinor: input.amountMinor },
      { accountId: input.paidFromAccountId, creditMinor: input.amountMinor },
    ],
  };
}

/**
 * Undoing an expense paid from a drawer that has been counted since. The count took the payment as made, so the
 * drawer's cash is settled and must not move again: cash that never left showed as over then, and that is what the
 * expense is taken back from. Debit cash over/short instead of cash on hand; the rest is the plain reversal.
 */
export function countedDrawerReversal(
  entry: PostedJournalEntry,
  entryDate: string,
  description: string,
  accounts: { readonly cashAccountId: string; readonly overShortAccountId: string },
): JournalEntryDraft {
  const draft = reversalOf(entry, entryDate, description);
  return {
    ...draft,
    lines: draft.lines.map((l) =>
      l.accountId === accounts.cashAccountId ? { ...l, accountId: accounts.overShortAccountId } : l,
    ),
  };
}
