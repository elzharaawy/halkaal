import { SYSTEM_ACCOUNT_CODES } from './chart';
import { LedgerError } from './errors';
import type { Account, JournalEntryDraft } from './types';
import type { CurrencyCode } from '@tably/domain';

/** A line of a manual entry as typed: one side positive, the other zero. */
export interface ManualLine {
  readonly accountId: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
  readonly memo?: string | null;
}

export interface ManualEntryInput {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string | null;
  readonly entryDate: string;
  readonly description: string;
  readonly currency: CurrencyCode;
  /** The request it comes from: the entry's source (`manual`, request id). */
  readonly requestId: string;
  readonly lines: readonly ManualLine[];
}

/** Debit total of typed lines (equal to the credits once balanced). */
export const manualTotal = (lines: readonly ManualLine[]): number =>
  lines.reduce((s, l) => s + l.debitMinor, 0);

/**
 * What stops typed lines from posting, first problem first, or null when they can post (phase 5 decision 5:
 * at least two lines, each one side only, balanced, active accounts of the business and no system account).
 */
export function manualEntryProblem(
  businessId: string,
  lines: readonly ManualLine[],
  chart: readonly Account[],
): LedgerError | null {
  const byId = new Map(chart.map((a) => [a.id, a]));
  if (lines.length < 2)
    return new LedgerError('TOO_FEW_LINES', 'A journal needs at least two lines');
  for (const [i, l] of lines.entries()) {
    const n = i + 1;
    if (
      !Number.isSafeInteger(l.debitMinor) ||
      !Number.isSafeInteger(l.creditMinor) ||
      l.debitMinor < 0 ||
      l.creditMinor < 0
    )
      return new LedgerError(
        'INVALID_AMOUNT',
        `Line ${n}: amounts are whole cents, never negative`,
        i,
      );
    if (l.debitMinor > 0 && l.creditMinor > 0)
      return new LedgerError('BOTH_SIDES', `Line ${n}: a debit or a credit, not both`, i);
    if (l.debitMinor === 0 && l.creditMinor === 0)
      return new LedgerError('NO_SIDE', `Line ${n}: give a debit or a credit`, i);
    const a = byId.get(l.accountId);
    if (!a || a.businessId !== businessId)
      return new LedgerError('UNKNOWN_ACCOUNT', `Line ${n}: choose an account of this business`, i);
    if (!a.isActive)
      return new LedgerError('INACTIVE_ACCOUNT', `Line ${n}: ${a.code} ${a.name} is archived`, i);
    if (SYSTEM_ACCOUNT_CODES.includes(a.code))
      return new LedgerError(
        'SYSTEM_ACCOUNT',
        `Line ${n}: ${a.code} ${a.name} is fed only by Tably's own postings`,
        i,
      );
  }
  const debits = manualTotal(lines);
  const credits = lines.reduce((s, l) => s + l.creditMinor, 0);
  if (debits !== credits)
    return new LedgerError(
      'UNBALANCED',
      `Debits and credits differ by ${Math.abs(debits - credits)} cents`,
    );
  return null;
}

/** The journal entry a manual entry posts (source `manual`, the request's id). Throws its first problem. */
export function manualEntry(input: ManualEntryInput, chart: readonly Account[]): JournalEntryDraft {
  const problem = manualEntryProblem(input.businessId, input.lines, chart);
  if (problem) throw problem;
  if (!input.description.trim())
    throw new LedgerError('MISSING_DESCRIPTION', 'Give the entry a description');
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId,
    entryDate: input.entryDate,
    description: input.description.trim(),
    currency: input.currency,
    sourceType: 'manual',
    sourceId: input.requestId,
    lines: input.lines.map((l) => ({
      accountId: l.accountId,
      ...(l.debitMinor > 0 ? { debitMinor: l.debitMinor } : { creditMinor: l.creditMinor }),
      ...(l.memo ? { memo: l.memo } : {}),
    })),
  };
}
