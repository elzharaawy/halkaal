import type { CurrencyCode, DisposalKind } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft, JournalLineDraft } from './types';

/*
 * Fixed assets (docs/phase-9-plan.md §10.3). 1500 is what things cost, 1590 what they have lost since: the two together
 * are what is left. No entry here is dated by itself: a purchase and a sale by a person, a month by its last day.
 */

interface AssetBase {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
}

const cents = (n: number, least: number) => {
  if (!Number.isSafeInteger(n) || n < least)
    throw new LedgerError('INVALID_AMOUNT', `Amounts are whole cents of ${least} or more`);
  return n;
};
/** Lines with an amount only: above zero a debit, below a credit. */
const lines = (
  all: readonly (readonly [accountId: string, signed: number])[],
): JournalLineDraft[] =>
  all.flatMap(([accountId, n]): JournalLineDraft[] =>
    n > 0 ? [{ accountId, debitMinor: n }] : n < 0 ? [{ accountId, creditMinor: 0 - n }] : [],
  );
const head = (b: AssetBase) => ({
  orgId: b.orgId,
  businessId: b.businessId,
  locationId: b.locationId,
  entryDate: b.entryDate,
  currency: b.currency,
});

export interface AssetAddedInput extends AssetBase {
  readonly assetId: string;
  readonly name: string;
  readonly costMinor: number;
  readonly costAccountId: string;
  /** The bank, the expense it moves from, or opening equity. */
  readonly fromAccountId: string;
  /** For something owned before: what it has lost already. */
  readonly lostBefore?: { readonly accountId: string; readonly amountMinor: number };
}

/** An asset added that was not on 1500 yet: debit what it cost, credit where that comes from. */
export function assetAddedEntry(input: AssetAddedInput): JournalEntryDraft {
  const cost = cents(input.costMinor, 1);
  const lost = cents(input.lostBefore?.amountMinor ?? 0, 0);
  if (lost > cost) throw new LedgerError('INVALID_AMOUNT', 'It cannot have lost more than it cost');
  return {
    ...head(input),
    description: `Fixed asset: ${input.name}`,
    sourceType: 'fixed_asset',
    sourceId: input.assetId,
    lines: lines([
      [input.costAccountId, cost],
      [input.lostBefore?.accountId ?? '', 0 - lost],
      [input.fromAccountId, lost - cost],
    ]),
  };
}

export interface DepreciationInput extends AssetBase {
  readonly runId: string;
  /** "December 2026". */
  readonly month: string;
  /** One per asset. */
  readonly amounts: readonly number[];
  readonly expenseAccountId: string;
  readonly lostAccountId: string;
}

/** A month of one venue's assets; null when none of them loses a cent. */
export function depreciationEntry(input: DepreciationInput): JournalEntryDraft | null {
  const total = input.amounts.reduce((n, a) => n + cents(a, 0), 0);
  if (total === 0) return null;
  return {
    ...head(input),
    description: `Depreciation, ${input.month}`,
    sourceType: 'depreciation',
    sourceId: input.runId,
    lines: lines([
      [input.expenseAccountId, total],
      [input.lostAccountId, 0 - total],
    ]),
  };
}

export interface AssetDisposalEntryInput extends AssetBase {
  readonly disposalId: string;
  readonly kind: DisposalKind;
  readonly name: string;
  readonly costMinor: number;
  readonly lostMinor: number;
  /** Paid into the bank. */
  readonly paidMinor: number;
  readonly costAccountId: string;
  readonly lostAccountId: string;
  readonly bankAccountId: string;
  readonly resultAccountId: string;
}

/** Sold or scrapped: it leaves 1500 and 1590, and what is left less what came in is the loss (or the gain). */
export function assetDisposalEntry(input: AssetDisposalEntryInput): JournalEntryDraft {
  const cost = cents(input.costMinor, 1);
  const lost = cents(input.lostMinor, 0);
  const paid = cents(input.paidMinor, 0);
  return {
    ...head(input),
    description: `${input.kind === 'sold' ? 'Sold' : 'Scrapped'}: ${input.name}`,
    sourceType: 'asset_disposal',
    sourceId: input.disposalId,
    lines: lines([
      [input.bankAccountId, paid],
      [input.lostAccountId, lost],
      [input.resultAccountId, cost - lost - paid],
      [input.costAccountId, 0 - cost],
    ]),
  };
}

export interface LossesUndoneInput extends AssetBase {
  readonly assetId: string;
  readonly name: string;
  /** All its months, posted so far. */
  readonly amountMinor: number;
  readonly expenseAccountId: string;
  readonly lostAccountId: string;
}

/** An asset added by mistake: its months are taken back in one entry (each shared its own with other assets). */
export function lossesUndoneEntry(input: LossesUndoneInput): JournalEntryDraft {
  const amount = cents(input.amountMinor, 1);
  return {
    ...head(input),
    description: `Depreciation taken back: ${input.name}`,
    sourceType: 'fixed_asset_undo',
    sourceId: input.assetId,
    lines: lines([
      [input.lostAccountId, amount],
      [input.expenseAccountId, 0 - amount],
    ]),
  };
}
