import type { AccountType, CurrencyCode } from '@tably/domain';

export interface Account {
  readonly id: string;
  readonly businessId: string;
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: CurrencyCode;
  readonly isActive: boolean;
  /** Only Tably posts to it. Left out: by its code (a business may use the code of a later account for its own). */
  readonly isSystem?: boolean;
}

/** A line as the caller supplies it: exactly one of debitMinor / creditMinor, a positive integer. */
export interface JournalLineDraft {
  readonly accountId: string;
  readonly debitMinor?: number;
  readonly creditMinor?: number;
  readonly memo?: string;
}

export interface JournalEntryDraft {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId?: string | null;
  /** Accounting date, YYYY-MM-DD. */
  readonly entryDate: string;
  readonly description: string;
  readonly currency: CurrencyCode;
  /** What caused this entry, e.g. 'sale' + sale id. Used for idempotency and audit. */
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  readonly reversesEntryId?: string | null;
  readonly lines: readonly JournalLineDraft[];
}

export interface PostedJournalLine {
  readonly id: string;
  readonly lineNo: number;
  readonly accountId: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
  readonly memo: string | null;
}

export interface PostedJournalEntry {
  readonly id: string;
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string | null;
  readonly entryDate: string;
  readonly description: string;
  readonly currency: CurrencyCode;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly reversesEntryId: string | null;
  readonly postedAt: string;
  readonly lines: readonly PostedJournalLine[];
  readonly totalMinor: number;
}
