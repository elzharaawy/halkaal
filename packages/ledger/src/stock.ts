import { allocate, money, type CurrencyCode } from '@tably/domain';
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

export interface OpeningAmount extends InventoryAmount {
  /** Cost of sales 5000 / 5010 / 5020: where stock delivered before go-live, and gone by the count, belongs. */
  readonly usedAccountId: string;
}

export interface OpeningStockInput extends StockEntryBase {
  /** The first count that is being posted. */
  readonly countId: string;
  readonly locationName: string;
  /** Per category: what the count adds to the value already on the books, or takes off it (below zero). */
  readonly amounts: readonly OpeningAmount[];
  /** 3900 Opening Balance Equity: stock on hand at go-live (3000 Owner's equity before 2026-12-26). */
  readonly equityAccountId: string;
}

/**
 * The opening stock from a first count. Stock put in before it (deliveries, an item's own opening stock) is on the
 * books already, so only the difference posts: more than was on the books debits inventory and credits opening balance equity;
 * less was used before the stock was counted, so it debits cost of sales and credits inventory. Amounts are summed per
 * account and side, never netted across items. Nothing to change posts nothing (null).
 */
export function openingStockEntry(input: OpeningStockInput): JournalEntryDraft | null {
  const side = (
    keep: (n: number) => boolean,
    accountOf: (a: OpeningAmount) => string = (a) => a.accountId,
  ) =>
    perAccount(
      input.amounts
        .filter((a) => !Number.isSafeInteger(a.valueMinor) || keep(a.valueMinor))
        .map((a) => ({ accountId: accountOf(a), valueMinor: Math.abs(a.valueMinor) })),
    );
  const added = side((n) => n > 0);
  const total = added.reduce((s, a) => s + a.valueMinor, 0);
  const less = (n: number) => n < 0;
  if (total === 0 && !input.amounts.some((a) => less(a.valueMinor))) return null;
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
      ...added.map((a) => ({ accountId: a.accountId, debitMinor: a.valueMinor })),
      ...(total > 0 ? [{ accountId: input.equityAccountId, creditMinor: total }] : []),
      ...side(less, (a) => a.usedAccountId).map((a) => ({
        accountId: a.accountId,
        debitMinor: a.valueMinor,
      })),
      ...side(less).map((a) => ({ accountId: a.accountId, creditMinor: a.valueMinor })),
    ],
  };
}

export interface ItemOpeningInput extends StockEntryBase {
  readonly stockItemId: string;
  readonly itemName: string;
  readonly locationName: string;
  readonly valueMinor: number;
  readonly inventoryAccountId: string;
  /** 3900 Opening Balance Equity. */
  readonly equityAccountId: string;
}

/** Stock on hand when an item is added: inventory up, opening balance equity up. Free stock posts nothing (null). */
export function itemOpeningEntry(input: ItemOpeningInput): JournalEntryDraft | null {
  const [amount] = perAccount([
    { accountId: input.inventoryAccountId, valueMinor: input.valueMinor },
  ]);
  if (!amount || amount.valueMinor === 0) return null;
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Opening stock of ${input.itemName} at ${input.locationName}`,
    currency: input.currency,
    sourceType: 'stock_item_opening',
    sourceId: input.stockItemId,
    lines: [
      { accountId: amount.accountId, debitMinor: amount.valueMinor },
      { accountId: input.equityAccountId, creditMinor: amount.valueMinor },
    ],
  };
}

/** Stock value leaving one inventory account for an expense account (cost of sales, waste). */
export interface StockOutAmount {
  readonly expenseAccountId: string;
  readonly inventoryAccountId: string;
  readonly valueMinor: number;
}

/**
 * A stock item's cost shared between what was sold and what was given free, by the quantity each used. The parts add
 * up to the cost to the cent.
 */
export function splitCost(
  valueMinor: number,
  usedMilli: number,
  freeMilli: number,
): { soldMinor: number; freeMinor: number } {
  if (freeMilli <= 0 || usedMilli <= 0) return { soldMinor: valueMinor, freeMinor: 0 };
  if (freeMilli >= usedMilli) return { soldMinor: 0, freeMinor: valueMinor };
  const [sold, free] = allocate(money(valueMinor), [usedMilli - freeMilli, freeMilli]);
  return { soldMinor: sold!.amountMinor, freeMinor: free!.amountMinor };
}

function stockOut(
  input: StockEntryBase,
  head: { sourceType: string; sourceId: string; description: string },
  amounts: readonly StockOutAmount[],
): JournalEntryDraft | null {
  const debit = new Map<string, number>();
  const credit = new Map<string, number>();
  for (const a of amounts) {
    if (!Number.isSafeInteger(a.valueMinor) || a.valueMinor < 0)
      throw new LedgerError('INVALID_AMOUNT', 'Stock values are whole cents of zero or more');
    if (a.valueMinor === 0) continue;
    debit.set(a.expenseAccountId, (debit.get(a.expenseAccountId) ?? 0) + a.valueMinor);
    credit.set(a.inventoryAccountId, (credit.get(a.inventoryAccountId) ?? 0) + a.valueMinor);
  }
  if (debit.size === 0) return null;
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: head.description,
    currency: input.currency,
    sourceType: head.sourceType,
    sourceId: head.sourceId,
    lines: [
      ...[...debit].map(([accountId, v]) => ({ accountId, debitMinor: v })),
      ...[...credit].map(([accountId, v]) => ({ accountId, creditMinor: v })),
    ],
  };
}

export interface StockSaleInput extends StockEntryBase {
  /**
   * `stock_sale`: what a paid order used (source = the order). `stock_shortfall`: stock sold before it was there
   * (the level was below zero, so the sale took no value) gets its cost when a delivery arrives (source = the receipt).
   */
  readonly sourceType: 'stock_sale' | 'stock_shortfall';
  readonly sourceId: string;
  readonly label: string;
  /**
   * Per category: cost of sales 5000 / 5010 / 5020 (or 5110 for what was given free) against inventory 1200 / 1210 /
   * 1220.
   */
  readonly amounts: readonly StockOutAmount[];
}

/** Cost of sales: debit cost of sales (complimentary items their own account), credit inventory. Nothing worth money posts nothing (null). */
export function stockSaleEntry(input: StockSaleInput): JournalEntryDraft | null {
  return stockOut(
    input,
    {
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      description:
        input.sourceType === 'stock_sale'
          ? `Cost of sales for order ${input.label}`
          : `Cost of stock sold before ${input.label} arrived`,
    },
    input.amounts,
  );
}

export interface WasteInput extends StockEntryBase {
  readonly wasteId: string;
  readonly label: string;
  /** Per category: 5100 waste and spoilage against inventory 1200 / 1210 / 1220. */
  readonly amounts: readonly StockOutAmount[];
}

/** Waste: debit waste and spoilage (5100), credit inventory. Nothing worth money posts nothing (null). */
export function wasteEntry(input: WasteInput): JournalEntryDraft | null {
  return stockOut(
    input,
    { sourceType: 'stock_waste', sourceId: input.wasteId, description: `Waste: ${input.label}` },
    input.amounts,
  );
}

/**
 * Stock value moving either way between inventory and an expense account. A positive `valueMinor` leaves inventory
 * for the expense (a loss, more used); a negative one comes back into inventory (a gain, stock returned). Debits and
 * credits are kept gross, so a count with losses and gains shows both.
 */
export interface StockShift {
  readonly expenseAccountId: string;
  readonly inventoryAccountId: string;
  readonly valueMinor: number;
}

function stockShiftEntry(
  input: StockEntryBase,
  head: { sourceType: string; sourceId: string; description: string },
  shifts: readonly StockShift[],
): JournalEntryDraft | null {
  const debit = new Map<string, number>();
  const credit = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  for (const s of shifts) {
    if (!Number.isSafeInteger(s.valueMinor))
      throw new LedgerError('INVALID_AMOUNT', 'Stock values are whole cents');
    if (s.valueMinor > 0) {
      add(debit, s.expenseAccountId, s.valueMinor);
      add(credit, s.inventoryAccountId, s.valueMinor);
    } else if (s.valueMinor < 0) {
      add(debit, s.inventoryAccountId, -s.valueMinor);
      add(credit, s.expenseAccountId, -s.valueMinor);
    }
  }
  if (debit.size === 0) return null;
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: head.description,
    currency: input.currency,
    sourceType: head.sourceType,
    sourceId: head.sourceId,
    lines: [
      ...[...debit].map(([accountId, v]) => ({ accountId, debitMinor: v })),
      ...[...credit].map(([accountId, v]) => ({ accountId, creditMinor: v })),
    ],
  };
}

export interface CountAdjustmentInput extends StockEntryBase {
  readonly countId: string;
  readonly label: string;
  /** Per category, against 5100: positive = a loss (Dr 5100, Cr inventory), negative = a gain. */
  readonly shifts: readonly StockShift[];
}

/** A regular count's differences: losses to waste and spoilage, gains back into inventory. Null when it matched. */
export function countAdjustmentEntry(input: CountAdjustmentInput): JournalEntryDraft | null {
  return stockShiftEntry(
    input,
    {
      sourceType: 'stock_count',
      sourceId: input.countId,
      description: `Stock count ${input.label}`,
    },
    input.shifts,
  );
}

/** Cost booked apart from a sale (docs/phase-8-plan.md §9), between inventory and cost of sales. */
export const STOCK_COST_SOURCES = [
  // Simple: stock goes into a kitchen, or comes back out of one
  'stock_to_kitchen',
  'stock_from_kitchen',
  // Audit: what is gone at a full count
  'stock_audit',
  // the method changes: what kitchens held back into stock, and what the new method has as cost
  'stock_method_put_back',
  'stock_method_change',
] as const;
export interface StockCostInput extends StockEntryBase {
  readonly sourceType: (typeof STOCK_COST_SOURCES)[number];
  readonly sourceId: string;
  readonly description: string;
  /** Positive: from inventory into cost. */
  readonly shifts: readonly StockShift[];
}

/** Null when nothing worth money moved. */
export const stockCostEntry = (input: StockCostInput): JournalEntryDraft | null =>
  stockShiftEntry(input, input, input.shifts);

export interface StockReturnInput extends StockEntryBase {
  readonly returnId: string;
  readonly label: string;
  /** Back from cost of sales into inventory (Dr inventory, Cr 5000 / 5010 / 5020). */
  readonly amounts: readonly StockOutAmount[];
}

/** Stock put back after a refund: the reverse of the cost of sales it left with. */
export function stockReturnEntry(input: StockReturnInput): JournalEntryDraft | null {
  return stockShiftEntry(
    input,
    {
      sourceType: 'stock_return',
      sourceId: input.returnId,
      description: `Returned to stock: ${input.label}`,
    },
    input.amounts.map((a) => ({ ...a, valueMinor: -a.valueMinor })),
  );
}

export interface DeductionRerunInput extends StockEntryBase {
  readonly runId: string;
  readonly label: string;
  /** Against cost of sales: positive = the corrected recipes used more, negative = less. */
  readonly shifts: readonly StockShift[];
}

/** The correction a re-run of deductions makes, all its orders in one entry. Null when nothing changed. */
export function deductionRerunEntry(input: DeductionRerunInput): JournalEntryDraft | null {
  return stockShiftEntry(
    input,
    {
      sourceType: 'stock_rerun',
      sourceId: input.runId,
      description: `Deductions re-run ${input.label}`,
    },
    input.shifts,
  );
}

export interface SupplierCreditInput extends StockEntryBase {
  readonly creditId: string;
  readonly supplierName: string;
  readonly amountMinor: number;
  readonly payableAccountId: string;
  /**
   * Goods bill: the stock value the credit takes out of inventory (goods sent back at their book value, or an
   * allowance on what is still on hand), and the cost-of-sales account that takes the rest (an allowance on stock already
   * used, or the difference between the credit and the book value of what was sent back; it may be negative).
   */
  readonly stock?: {
    readonly inventoryAccountId: string;
    readonly inventoryMinor: number;
    readonly costOfSalesAccountId: string;
  };
  /** Expense bill: the expense account the bill was entered against. */
  readonly expenseAccountId?: string;
}

/** A supplier's credit note: owe less (Dr 2300), and take the value off what the bill bought. */
export function supplierCreditEntry(input: SupplierCreditInput): JournalEntryDraft {
  const amount = input.amountMinor;
  if (!Number.isSafeInteger(amount) || amount <= 0)
    throw new LedgerError('INVALID_AMOUNT', 'A credit note needs a positive amount');
  const lines: { accountId: string; debitMinor?: number; creditMinor?: number }[] = [
    { accountId: input.payableAccountId, debitMinor: amount },
  ];
  if (input.stock) {
    const inv = input.stock.inventoryMinor;
    if (!Number.isSafeInteger(inv) || inv < 0)
      throw new LedgerError('INVALID_AMOUNT', 'Stock values are whole cents of zero or more');
    if (inv > 0) lines.push({ accountId: input.stock.inventoryAccountId, creditMinor: inv });
    const rest = amount - inv;
    if (rest > 0) lines.push({ accountId: input.stock.costOfSalesAccountId, creditMinor: rest });
    if (rest < 0) lines.push({ accountId: input.stock.costOfSalesAccountId, debitMinor: -rest });
  } else if (input.expenseAccountId) {
    lines.push({ accountId: input.expenseAccountId, creditMinor: amount });
  } else throw new LedgerError('TOO_FEW_LINES', 'A credit note needs stock or an expense account');
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId ?? null,
    entryDate: input.entryDate,
    description: `Credit note from ${input.supplierName}`,
    currency: input.currency,
    sourceType: 'supplier_credit',
    sourceId: input.creditId,
    lines,
  };
}
