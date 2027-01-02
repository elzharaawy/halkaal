import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft } from './types';

interface CashEntryBase {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId?: string | null;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
  /** The drawer: cash on hand. */
  readonly cashAccountId: string;
}

export interface CashMovementInput extends CashEntryBase {
  readonly movementId: string;
  readonly kind: 'in' | 'out';
  readonly amountMinor: number;
  readonly reason: string;
  /** Where cash put into the drawer came from (cash in transit, e.g. from the safe or bank). */
  readonly cashInAccountId: string;
  /** Where cash taken out of the drawer goes (paid outs expense). */
  readonly paidOutAccountId: string;
}

/**
 * Cash put into the drawer (debit cash on hand, credit cash in transit) or paid out of it
 * (debit paid outs, credit cash on hand).
 */
export function cashMovementEntry(input: CashMovementInput): JournalEntryDraft {
  const amount = input.amountMinor;
  if (!Number.isSafeInteger(amount) || amount <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'Cash movements need a positive integer amount');
  const [debit, credit] =
    input.kind === 'in'
      ? [input.cashAccountId, input.cashInAccountId]
      : [input.paidOutAccountId, input.cashAccountId];
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `${input.kind === 'in' ? 'Cash in' : 'Paid out'}: ${input.reason}`,
    currency: input.currency,
    sourceType: 'cash_movement',
    sourceId: input.movementId,
    lines: [
      { accountId: debit, debitMinor: amount },
      { accountId: credit, creditMinor: amount },
    ],
  };
}

export interface CashOverShortInput extends CashEntryBase {
  readonly shiftId: string;
  readonly drawerName: string;
  /** Counted minus expected: positive is over, negative is short. */
  readonly differenceMinor: number;
  readonly overShortAccountId: string;
}

/**
 * The drawer's over/short at close. Over: debit cash on hand, credit cash over/short.
 * Short: debit cash over/short, credit cash on hand. A drawer that balances posts nothing (null).
 */
export function cashOverShortEntry(input: CashOverShortInput): JournalEntryDraft | null {
  const diff = input.differenceMinor;
  if (!Number.isSafeInteger(diff))
    throw new LedgerError('INVALID_AMOUNT', 'The difference must be an integer amount');
  if (diff === 0) return null;
  const amount = Math.abs(diff);
  const [debit, credit] =
    diff > 0
      ? [input.cashAccountId, input.overShortAccountId]
      : [input.overShortAccountId, input.cashAccountId];
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `${input.drawerName} ${diff > 0 ? 'over' : 'short'} at close`,
    currency: input.currency,
    sourceType: 'shift_close',
    sourceId: input.shiftId,
    lines: [
      { accountId: debit, debitMinor: amount },
      { accountId: credit, creditMinor: amount },
    ],
  };
}
