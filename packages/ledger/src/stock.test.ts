import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LedgerError } from './errors';
import { post } from './post';
import {
  countAdjustmentEntry,
  deductionRerunEntry,
  itemOpeningEntry,
  openingStockEntry,
  splitCost,
  stockReturnEntry,
  stockSaleEntry,
  supplierCreditEntry,
  wasteEntry,
} from './stock';
import type { Account } from './types';

const ORG = '01900000-0000-7000-8000-000000000001';
const BIZ = '01900000-0000-7000-8000-000000000002';
const acc = (id: string, code: string, type: Account['type']): Account => ({
  id,
  businessId: BIZ,
  code,
  name: code,
  type,
  currency: 'USD',
  isActive: true,
});
const chart = [
  acc('food', '1200', 'asset'),
  acc('bev', '1210', 'asset'),
  acc('pack', '1220', 'asset'),
  acc('equity', '3900', 'equity'),
  acc('cos-food', '5000', 'expense'),
  acc('cos-bev', '5010', 'expense'),
  acc('waste', '5100', 'expense'),
  acc('ap', '2300', 'liability'),
  acc('supplies', '6300', 'expense'),
];
const base = {
  orgId: ORG,
  businessId: BIZ,
  entryDate: '2026-12-21',
  currency: 'USD' as const,
  countId: 'count-1',
  locationName: 'Camden High St',
  equityAccountId: 'equity',
};

const food = { accountId: 'food', usedAccountId: 'cos-food' };
const bev = { accountId: 'bev', usedAccountId: 'cos-bev' };
const pack = { accountId: 'pack', usedAccountId: 'cos-food' };

describe('openingStockEntry()', () => {
  it('debits each inventory account and credits opening balance equity with the total', () => {
    const draft = openingStockEntry({
      ...base,
      amounts: [
        { ...food, valueMinor: 781_210 },
        { ...bev, valueMinor: 299_015 },
        { ...pack, valueMinor: 23_415 },
        { ...food, valueMinor: 90 },
      ],
    })!;
    expect(draft.sourceType).toBe('stock_opening');
    expect(draft.sourceId).toBe('count-1');
    const entry = post(draft, chart);
    const line = (id: string) => entry.lines.find((l) => l.accountId === id)!;
    expect(line('food').debitMinor).toBe(781_300);
    expect(line('bev').debitMinor).toBe(299_015);
    expect(line('pack').debitMinor).toBe(23_415);
    expect(line('equity').creditMinor).toBe(1_103_730);
  });
  it('posts nothing when nothing counted is worth money', () => {
    expect(openingStockEntry({ ...base, amounts: [] })).toBeNull();
    expect(openingStockEntry({ ...base, amounts: [{ ...food, valueMinor: 0 }] })).toBeNull();
  });
  it('books only the difference: less than was delivered was used before the count', () => {
    const draft = openingStockEntry({
      ...base,
      amounts: [
        { ...food, valueMinor: 400 },
        { ...food, valueMinor: -150 },
        { ...bev, valueMinor: -225 },
      ],
    })!;
    const net: Record<string, number> = {};
    for (const l of post(draft, chart).lines)
      net[l.accountId] = (net[l.accountId] ?? 0) + l.debitMinor - l.creditMinor;
    expect(net).toEqual({ food: 250, bev: -225, equity: -400, 'cos-food': 150, 'cos-bev': 225 });
  });
  it('refuses fractions', () => {
    for (const valueMinor of [1.5, -1.5, Number.NaN])
      expect(() => openingStockEntry({ ...base, amounts: [{ ...food, valueMinor }] })).toThrow(
        LedgerError,
      );
  });
  it('always balances', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            account: fc.constantFrom(food, bev, pack),
            valueMinor: fc.integer({ min: -10_000_000, max: 10_000_000 }),
          }),
          { maxLength: 40 },
        ),
        (rows) => {
          const amounts = rows.map((r) => ({ ...r.account, valueMinor: r.valueMinor }));
          const draft = openingStockEntry({ ...base, amounts });
          if (!draft) return;
          const entry = post(draft, chart);
          const debit = entry.lines.reduce((s, l) => s + l.debitMinor, 0);
          const credit = entry.lines.reduce((s, l) => s + l.creditMinor, 0);
          expect(debit).toBe(credit);
          expect(debit).toBe(amounts.reduce((s, a) => s + Math.abs(a.valueMinor), 0));
        },
      ),
    );
  });
});

import { goodsReceiptEntry, supplierBillEntry, supplierPaymentEntry } from './purchasing';

describe('purchasing entries', () => {
  const base = {
    orgId: 'o',
    businessId: 'b',
    locationId: 'l',
    entryDate: '2026-12-21',
    currency: 'USD' as const,
    payableAccountId: 'ap',
  };

  it('a goods receipt debits inventory and credits payable for the same total', () => {
    const e = goodsReceiptEntry({
      ...base,
      receiptId: 'r1',
      supplierName: 'Greco Foods',
      purchaseOrderNumber: 42,
      amounts: [
        { accountId: 'food', valueMinor: 30_000 },
        { accountId: 'bev', valueMinor: 3_480 },
        { accountId: 'food', valueMinor: 1_000 },
      ],
    })!;
    expect(e.sourceType).toBe('goods_receipt');
    expect(e.description).toContain('PO-0042');
    expect(e.lines).toEqual([
      { accountId: 'food', debitMinor: 31_000 },
      { accountId: 'bev', debitMinor: 3_480 },
      { accountId: 'ap', creditMinor: 34_480 },
    ]);
  });

  it('a receipt worth nothing posts nothing', () => {
    expect(
      goodsReceiptEntry({
        ...base,
        receiptId: 'r',
        supplierName: 'x',
        purchaseOrderNumber: 1,
        amounts: [],
      }),
    ).toBeNull();
  });

  it('a bill in lines debits each account once and balances, whatever the lines', () => {
    const bill = (lines: { accountId: string; amountMinor: number }[]) =>
      supplierBillEntry({ ...base, billId: 'b', supplierName: 'C', description: 'D', lines });
    expect(
      bill([
        { accountId: '6300', amountMinor: 4_899 },
        { accountId: '6520', amountMinor: 12_000 },
        { accountId: '6300', amountMinor: 1 },
        { accountId: '6540', amountMinor: 0 },
      ]).lines,
    ).toEqual([
      { accountId: '6300', debitMinor: 4_900 },
      { accountId: '6520', debitMinor: 12_000 },
      { accountId: 'ap', creditMinor: 16_900 },
    ]);
    expect(() => bill([{ accountId: '6300', amountMinor: 0 }])).toThrow();
    expect(() => bill([{ accountId: '6300', amountMinor: -1 }])).toThrow();
    const line = fc.record({
      accountId: fc.constantFrom('a', 'b', 'c'),
      amountMinor: fc.integer({ min: 1, max: 1_000_000_000 }),
    });
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 100 }), (lines) => {
        const e = bill(lines);
        const credit = e.lines.reduce((n, l) => n + (l.creditMinor ?? 0), 0);
        expect(credit).toBe(lines.reduce((n, l) => n + l.amountMinor, 0));
        expect(e.lines.reduce((n, l) => n + (l.debitMinor ?? 0), 0)).toBe(credit);
        expect(new Set(e.lines.map((l) => l.accountId)).size).toBe(e.lines.length);
      }),
    );
  });

  it('bills and payments balance', () => {
    const bill = supplierBillEntry({
      ...base,
      billId: 'b1',
      supplierName: 'CleanCo',
      description: 'Sanitiser',
      lines: [{ accountId: 'exp', amountMinor: 4_500 }],
    });
    expect(bill.lines).toEqual([
      { accountId: 'exp', debitMinor: 4_500 },
      { accountId: 'ap', creditMinor: 4_500 },
    ]);
    const pay = supplierPaymentEntry({
      ...base,
      paymentId: 'p1',
      supplierName: 'CleanCo',
      amountMinor: 4_500,
      paidFromAccountId: 'bank',
    });
    expect(pay.lines).toEqual([
      { accountId: 'ap', debitMinor: 4_500 },
      { accountId: 'bank', creditMinor: 4_500 },
    ]);
    expect(() =>
      supplierPaymentEntry({
        ...base,
        paymentId: 'p',
        supplierName: 'x',
        amountMinor: 0,
        paidFromAccountId: 'bank',
      }),
    ).toThrow();
  });
});

describe('stockSaleEntry() and wasteEntry()', () => {
  const out = { orgId: ORG, businessId: BIZ, entryDate: '2026-12-21', currency: 'USD' as const };
  it('debits cost of sales per category and credits inventory, adding up per account', () => {
    const draft = stockSaleEntry({
      ...out,
      sourceType: 'stock_sale',
      sourceId: 'order-1',
      label: '#12 2026-12-21',
      amounts: [
        { expenseAccountId: 'cos-food', inventoryAccountId: 'food', valueMinor: 120 },
        { expenseAccountId: 'cos-food', inventoryAccountId: 'food', valueMinor: 24 },
        { expenseAccountId: 'cos-bev', inventoryAccountId: 'bev', valueMinor: 90 },
        { expenseAccountId: 'cos-bev', inventoryAccountId: 'bev', valueMinor: 0 },
      ],
    })!;
    expect(draft.sourceType).toBe('stock_sale');
    expect(draft.lines).toEqual([
      { accountId: 'cos-food', debitMinor: 144 },
      { accountId: 'cos-bev', debitMinor: 90 },
      { accountId: 'food', creditMinor: 144 },
      { accountId: 'bev', creditMinor: 90 },
    ]);
    expect(() => post(draft, chart)).not.toThrow();
  });

  it('posts nothing for nothing and refuses negatives', () => {
    expect(
      stockSaleEntry({
        ...out,
        sourceType: 'stock_shortfall',
        sourceId: 'r',
        label: 'x',
        amounts: [],
      }),
    ).toBeNull();
    expect(() =>
      wasteEntry({
        ...out,
        wasteId: 'w',
        label: 'x',
        amounts: [{ expenseAccountId: 'waste', inventoryAccountId: 'food', valueMinor: -1 }],
      }),
    ).toThrow(LedgerError);
  });

  it('waste always balances', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 1_000_000 }), { maxLength: 6 }), (values) => {
        const draft = wasteEntry({
          ...out,
          wasteId: 'w-1',
          label: 'Mozzarella',
          amounts: values.map((v, i) => ({
            expenseAccountId: 'waste',
            inventoryAccountId: i % 2 ? 'food' : 'bev',
            valueMinor: v,
          })),
        });
        if (values.every((v) => v === 0)) expect(draft).toBeNull();
        else expect(() => post(draft!, chart)).not.toThrow();
      }),
    );
  });
});

describe('slice 7 entries', () => {
  const head = { orgId: ORG, businessId: BIZ, entryDate: '2026-12-21', currency: 'USD' as const };
  const lineOf = (draft: Parameters<typeof post>[0]) => {
    const entry = post(draft, chart);
    return (id: string) => entry.lines.find((l) => l.accountId === id);
  };

  it('countAdjustmentEntry() books losses and gains gross, and nothing when the count matched', () => {
    const l = lineOf(
      countAdjustmentEntry({
        ...head,
        countId: 'c-2',
        label: '21 Dec',
        shifts: [
          { expenseAccountId: 'waste', inventoryAccountId: 'food', valueMinor: 25_055 },
          { expenseAccountId: 'waste', inventoryAccountId: 'bev', valueMinor: -3_815 },
        ],
      })!,
    );
    expect(l('waste')).toMatchObject({ debitMinor: 25_055, creditMinor: 0 });
    expect(l('food')?.creditMinor).toBe(25_055);
    expect(l('bev')?.debitMinor).toBe(3_815);
    expect(countAdjustmentEntry({ ...head, countId: 'c-3', label: 'x', shifts: [] })).toBeNull();
  });

  it('stockReturnEntry() and deductionRerunEntry() move value between cost of sales and inventory', () => {
    const r = stockReturnEntry({
      ...head,
      returnId: 'r-1',
      label: 'Beef',
      amounts: [{ expenseAccountId: 'cos-food', inventoryAccountId: 'food', valueMinor: 450 }],
    })!;
    expect(r.sourceType).toBe('stock_return');
    expect(lineOf(r)('food')?.debitMinor).toBe(450);
    const run = deductionRerunEntry({
      ...head,
      runId: 'run-1',
      label: '1 to 7 Dec',
      shifts: [
        { expenseAccountId: 'cos-food', inventoryAccountId: 'food', valueMinor: 1_000 },
        { expenseAccountId: 'cos-bev', inventoryAccountId: 'bev', valueMinor: -200 },
      ],
    })!;
    const l = lineOf(run);
    expect(l('cos-food')?.debitMinor).toBe(1_000);
    expect(l('bev')?.debitMinor).toBe(200);
  });

  it('supplierCreditEntry() owes less and takes the value off stock, the rest to cost of sales', () => {
    const stock = { inventoryAccountId: 'food', costOfSalesAccountId: 'cos-food' };
    const more = lineOf(
      supplierCreditEntry({
        ...head,
        creditId: 'cr-1',
        supplierName: 'Fresh Co',
        amountMinor: 1_000,
        payableAccountId: 'ap',
        stock: { ...stock, inventoryMinor: 700 },
      }),
    );
    expect(more('ap')?.debitMinor).toBe(1_000);
    expect(more('food')?.creditMinor).toBe(700);
    expect(more('cos-food')?.creditMinor).toBe(300);
    // goods sent back worth more on the books than the credit: the difference is a cost
    const less = lineOf(
      supplierCreditEntry({
        ...head,
        creditId: 'cr-2',
        supplierName: 'Fresh Co',
        amountMinor: 500,
        payableAccountId: 'ap',
        stock: { ...stock, inventoryMinor: 650 },
      }),
    );
    expect(less('cos-food')?.debitMinor).toBe(150);
    const expense = lineOf(
      supplierCreditEntry({
        ...head,
        creditId: 'cr-3',
        supplierName: 'Clean Co',
        amountMinor: 250,
        payableAccountId: 'ap',
        expenseAccountId: 'supplies',
      }),
    );
    expect(expense('supplies')?.creditMinor).toBe(250);
  });

  it('every re-run or count entry balances for any mix of shifts', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -1_000_000, max: 1_000_000 }), { maxLength: 6 }),
        (values) => {
          const draft = deductionRerunEntry({
            ...head,
            runId: 'p',
            label: 'p',
            shifts: values.map((v, i) => ({
              expenseAccountId: i % 2 ? 'cos-food' : 'cos-bev',
              inventoryAccountId: i % 3 ? 'food' : 'bev',
              valueMinor: v,
            })),
          });
          if (values.every((v) => v === 0)) expect(draft).toBeNull();
          else expect(() => post(draft!, chart)).not.toThrow();
        },
      ),
    );
  });
});

describe('splitCost()', () => {
  it('splits what an ingredient cost between sold and free, to the cent (property)', () => {
    fc.assert(
      fc.property(
        fc.nat(10_000_000),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.nat(1_000_000),
        (value, used, free) => {
          const { soldMinor, freeMinor } = splitCost(value, used, free);
          expect(soldMinor + freeMinor).toBe(value);
          expect(Math.min(soldMinor, freeMinor)).toBeGreaterThanOrEqual(0);
        },
      ),
    );
    expect(splitCost(100, 4, 1)).toEqual({ soldMinor: 75, freeMinor: 25 });
    expect(splitCost(100, 4, 4)).toEqual({ soldMinor: 0, freeMinor: 100 });
  });
});

describe('itemOpeningEntry()', () => {
  const entry = (valueMinor: number) =>
    itemOpeningEntry({
      ...base,
      stockItemId: 'item-1',
      itemName: 'Tomatoes',
      valueMinor,
      inventoryAccountId: 'food',
    });

  it('debits the inventory account and credits opening balance equity', () => {
    const draft = entry(3_600)!;
    expect(draft).toMatchObject({ sourceType: 'stock_item_opening', sourceId: 'item-1' });
    expect(draft.lines).toEqual([
      { accountId: 'food', debitMinor: 3_600 },
      { accountId: 'equity', creditMinor: 3_600 },
    ]);
    expect(() => post(draft, chart)).not.toThrow();
  });

  it('posts nothing for free stock and refuses half cents and negatives', () => {
    expect(entry(0)).toBeNull();
    expect(() => entry(-1)).toThrow(LedgerError);
    expect(() => entry(0.5)).toThrow(LedgerError);
  });
});
