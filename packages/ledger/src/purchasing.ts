import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { InventoryAmount } from './stock';
import type { JournalEntryDraft } from './types';

/* Journal entries for buying (docs/phase-4-plan.md §5). Accounts payable is 2300. */

interface PurchasingBase {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId?: string | null;
  readonly entryDate: string;
  readonly currency: CurrencyCode;
  readonly payableAccountId: string;
}

const positive = (n: number) => {
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'Amounts are whole cents above zero');
  return n;
};

export interface GoodsReceiptInput extends PurchasingBase {
  readonly receiptId: string;
  readonly supplierName: string;
  readonly purchaseOrderNumber: number;
  /** What arrived, per inventory account (food 1200, beverage 1210, packaging 1220), tax and delivery included. */
  readonly amounts: readonly InventoryAmount[];
}

/** Goods received: debit the inventory accounts with what arrived (tax included), credit accounts payable. */
export function goodsReceiptEntry(input: GoodsReceiptInput): JournalEntryDraft | null {
  const sums = new Map<string, number>();
  for (const a of input.amounts) {
    if (!Number.isSafeInteger(a.valueMinor) || a.valueMinor < 0)
      throw new LedgerError('INVALID_AMOUNT', 'Receipt values are whole cents of zero or more');
    sums.set(a.accountId, (sums.get(a.accountId) ?? 0) + a.valueMinor);
  }
  const debits = [...sums].filter(([, v]) => v > 0);
  const total = debits.reduce((s, [, v]) => s + v, 0);
  if (total === 0) return null;
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Goods received from ${input.supplierName} (PO-${String(input.purchaseOrderNumber).padStart(4, '0')})`,
    currency: input.currency,
    sourceType: 'goods_receipt',
    sourceId: input.receiptId,
    lines: [
      ...debits.map(([accountId, v]) => ({ accountId, debitMinor: v })),
      { accountId: input.payableAccountId, creditMinor: total },
    ],
  };
}

export interface SupplierBillInput extends PurchasingBase {
  readonly billId: string;
  readonly supplierName: string;
  readonly description: string;
  /** Its lines, tax included: what each puts on its expense account. */
  readonly lines: readonly { readonly accountId: string; readonly amountMinor: number }[];
}

/**
 * A bill for things that are not stock: one debit per expense account, in the order the lines name them, and one credit
 * to accounts payable. A line given free posts nothing.
 */
export function supplierBillEntry(input: SupplierBillInput): JournalEntryDraft {
  const sums = new Map<string, number>();
  for (const l of input.lines) {
    if (!Number.isSafeInteger(l.amountMinor) || l.amountMinor < 0)
      throw new LedgerError('INVALID_AMOUNT', 'Bill lines are whole cents of zero or more');
    if (l.amountMinor > 0) sums.set(l.accountId, (sums.get(l.accountId) ?? 0) + l.amountMinor);
  }
  const total = positive([...sums.values()].reduce((s, v) => s + v, 0));
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Bill from ${input.supplierName}: ${input.description}`,
    currency: input.currency,
    sourceType: 'supplier_bill',
    sourceId: input.billId,
    lines: [
      ...[...sums].map(([accountId, debitMinor]) => ({ accountId, debitMinor })),
      { accountId: input.payableAccountId, creditMinor: total },
    ],
  };
}

export interface SupplierPaymentInput extends PurchasingBase {
  readonly paymentId: string;
  readonly supplierName: string;
  readonly amountMinor: number;
  /** 1100 bank, or 1000 cash on hand when paid from the drawer. */
  readonly paidFromAccountId: string;
}

/** Paying a supplier: debit accounts payable, credit the bank (or the drawer). */
export function supplierPaymentEntry(input: SupplierPaymentInput): JournalEntryDraft {
  const amount = positive(input.amountMinor);
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Payment to ${input.supplierName}`,
    currency: input.currency,
    sourceType: 'supplier_payment',
    sourceId: input.paymentId,
    lines: [
      { accountId: input.payableAccountId, debitMinor: amount },
      { accountId: input.paidFromAccountId, creditMinor: amount },
    ],
  };
}
