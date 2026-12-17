import { newId } from '@tably/domain';
import { LedgerError } from './errors';
import type { Account, JournalEntryDraft, PostedJournalEntry, PostedJournalLine } from './types';

export interface PostOptions {
  /** Clock, injectable for tests. */
  now?: () => Date;
  /** Id generator, injectable for tests. Defaults to UUIDv7. */
  newId?: () => string;
}

type Chart = ReadonlyMap<string, Account> | readonly Account[];

function toMap(chart: Chart): ReadonlyMap<string, Account> {
  return chart instanceof Map
    ? chart
    : new Map((chart as readonly Account[]).map((a) => [a.id, a]));
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isPositiveMinor(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * Validate a journal entry against the chart of accounts and return the posted, immutable entry.
 * Throws LedgerError if the entry is not a valid, balanced double entry.
 *
 * This is pure: it does not write anything. Callers persist the result in the same DB transaction
 * that caused it (the database also enforces balance with a deferred constraint trigger).
 */
export function post(
  draft: JournalEntryDraft,
  chart: Chart,
  options: PostOptions = {},
): PostedJournalEntry {
  const accounts = toMap(chart);
  const makeId = options.newId ?? (() => newId());
  const now = options.now ?? (() => new Date());

  if (!isValidDate(draft.entryDate)) {
    throw new LedgerError('INVALID_DATE', `entryDate must be YYYY-MM-DD, got "${draft.entryDate}"`);
  }
  if (!draft.description.trim()) {
    throw new LedgerError('MISSING_DESCRIPTION', 'A journal entry needs a description');
  }
  if (draft.lines.length < 2) {
    throw new LedgerError('TOO_FEW_LINES', 'A journal entry needs at least two lines');
  }

  let totalDebit = 0;
  let totalCredit = 0;
  const lines: PostedJournalLine[] = draft.lines.map((line, index) => {
    const hasDebit = line.debitMinor !== undefined && line.debitMinor !== 0;
    const hasCredit = line.creditMinor !== undefined && line.creditMinor !== 0;
    if (hasDebit && hasCredit) {
      throw new LedgerError('BOTH_SIDES', `Line ${index + 1} has both a debit and a credit`, index);
    }
    if (!hasDebit && !hasCredit) {
      throw new LedgerError('NO_SIDE', `Line ${index + 1} has neither a debit nor a credit`, index);
    }
    const amount = (hasDebit ? line.debitMinor : line.creditMinor) as number;
    if (!isPositiveMinor(amount)) {
      throw new LedgerError(
        'INVALID_AMOUNT',
        `Line ${index + 1} amount must be a positive integer of minor units, got ${amount}`,
        index,
      );
    }

    const account = accounts.get(line.accountId);
    if (!account) {
      throw new LedgerError(
        'UNKNOWN_ACCOUNT',
        `Line ${index + 1} uses unknown account ${line.accountId}`,
        index,
      );
    }
    if (!account.isActive) {
      throw new LedgerError(
        'INACTIVE_ACCOUNT',
        `Line ${index + 1} uses inactive account ${account.code}`,
        index,
      );
    }
    if (account.businessId !== draft.businessId) {
      throw new LedgerError(
        'BUSINESS_MISMATCH',
        `Line ${index + 1} uses account ${account.code} from another business`,
        index,
      );
    }
    if (account.currency !== draft.currency) {
      throw new LedgerError(
        'CURRENCY_MISMATCH',
        `Line ${index + 1} account ${account.code} is in ${account.currency}, entry is in ${draft.currency}`,
        index,
      );
    }

    const debitMinor = hasDebit ? amount : 0;
    const creditMinor = hasCredit ? amount : 0;
    totalDebit += debitMinor;
    totalCredit += creditMinor;
    if (!Number.isSafeInteger(totalDebit) || !Number.isSafeInteger(totalCredit)) {
      throw new LedgerError('INVALID_AMOUNT', 'Entry total exceeds the safe integer range', index);
    }
    return Object.freeze({
      id: makeId(),
      lineNo: index + 1,
      accountId: line.accountId,
      debitMinor,
      creditMinor,
      memo: line.memo ?? null,
    });
  });

  if (totalDebit !== totalCredit) {
    throw new LedgerError(
      'UNBALANCED',
      `Entry is unbalanced: debits ${totalDebit} != credits ${totalCredit}`,
    );
  }

  return Object.freeze({
    id: makeId(),
    orgId: draft.orgId,
    businessId: draft.businessId,
    locationId: draft.locationId ?? null,
    entryDate: draft.entryDate,
    description: draft.description.trim(),
    currency: draft.currency,
    sourceType: draft.sourceType ?? null,
    sourceId: draft.sourceId ?? null,
    reversesEntryId: draft.reversesEntryId ?? null,
    postedAt: now().toISOString(),
    lines: Object.freeze(lines),
    totalMinor: totalDebit,
  });
}

/**
 * Build the draft that reverses a posted entry (debits and credits swapped).
 * Posted entries are never edited or deleted; corrections are made by reversing.
 */
export function reversalOf(
  entry: PostedJournalEntry,
  entryDate: string,
  description = `Reversal of ${entry.description}`,
): JournalEntryDraft {
  return {
    orgId: entry.orgId,
    businessId: entry.businessId,
    locationId: entry.locationId,
    entryDate,
    description,
    currency: entry.currency,
    sourceType: entry.sourceType,
    sourceId: entry.sourceId,
    reversesEntryId: entry.id,
    lines: entry.lines.map((l) => ({
      accountId: l.accountId,
      debitMinor: l.creditMinor || undefined,
      creditMinor: l.debitMinor || undefined,
      memo: l.memo ?? undefined,
    })),
  };
}

/** Validate and post the reversal of an entry. */
export function reverse(
  entry: PostedJournalEntry,
  chart: Chart,
  entryDate: string,
  options: PostOptions = {},
): PostedJournalEntry {
  return post(reversalOf(entry, entryDate), chart, options);
}
