import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft } from './types';

/*
 * Journal entries for stock (docs/phase-4-plan.md §5). Each stock item posts to the inventory account of its
 * category (food 1200, beverage 1210, packaging 1220); the caller resolves those to account ids.
 */

interface StockEntryBase {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId?: string | null;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
}

/** An amount of stock value on one inventory account. */
export interface InventoryAmount {
  readonly accountId: string;
  readonly valueMinor: number;
}

/** Add up amounts per account, in the order accounts first appear; refuses non-integers and negatives. */
function perAccount(amounts: readonly InventoryAmount[]): InventoryAmount[] {
  const sums = new Map<string, number>();
  for (const a of amounts) {
    if (!Number.isSafeInteger(a.valueMinor) || a.valueMinor < 0)
      throw new LedgerError('INVALID_AMOUNT', 'Stock values are whole cents of zero or more');
    sums.set(a.accountId, (sums.get(a.accountId) ?? 0) + a.valueMinor);
  }
  return [...sums].map(([accountId, valueMinor]) => ({ accountId, valueMinor }));
}

export interface OpeningStockInput extends StockEntryBase {
  /** The first count that is being posted. */
  readonly countId: string;
  readonly locationName: string;
  readonly amounts: readonly InventoryAmount[];
  /** 3000 Owner's equity: what the owner put in as stock on hand at go-live. */
  readonly equityAccountId: string;
}

/**
 * The opening stock from a first count: debit each inventory account with what was counted, credit owner's equity.
 * Nothing counted worth money posts nothing (null).
 */
export function openingStockEntry(input: OpeningStockInput): JournalEntryDraft | null {
  const debits = perAccount(input.amounts).filter((a) => a.valueMinor > 0);
  const total = debits.reduce((s, a) => s + a.valueMinor, 0);
  if (total === 0) return null;
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Opening stock at ${input.locationName}`,
    currency: input.currency,
    sourceType: 'stock_opening',
    sourceId: input.countId,
    lines: [
      ...debits.map((a) => ({ accountId: a.accountId, debitMinor: a.valueMinor })),
      { accountId: input.equityAccountId, creditMinor: total },
    ],
  };
}
