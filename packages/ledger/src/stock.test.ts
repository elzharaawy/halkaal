import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LedgerError } from './errors';
import { post } from './post';
import { openingStockEntry, stockSaleEntry, wasteEntry } from './stock';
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
  acc('equity', '3000', 'equity'),
  acc('cos-food', '5000', 'expense'),
  acc('cos-bev', '5010', 'expense'),
  acc('waste', '5100', 'expense'),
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

describe('openingStockEntry()', () => {
  it('debits each inventory account and credits owner equity with the total', () => {
    const draft = openingStockEntry({
      ...base,
      amounts: [
        { accountId: 'food', valueMinor: 781_210 },
        { accountId: 'bev', valueMinor: 299_015 },
        { accountId: 'pack', valueMinor: 23_415 },
        { accountId: 'food', valueMinor: 90 },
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
    expect(
      openingStockEntry({ ...base, amounts: [{ accountId: 'food', valueMinor: 0 }] }),
    ).toBeNull();
  });
  it('refuses fractions and negative values', () => {
    for (const valueMinor of [-1, 1.5, Number.NaN])
      expect(() =>
        openingStockEntry({ ...base, amounts: [{ accountId: 'food', valueMinor }] }),
      ).toThrow(LedgerError);
  });
  it('always balances', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            accountId: fc.constantFrom('food', 'bev', 'pack'),
            valueMinor: fc.integer({ min: 0, max: 10_000_000 }),
          }),
          { maxLength: 40 },
        ),
        (amounts) => {
          const draft = openingStockEntry({ ...base, amounts });
          if (!draft) return;
          const entry = post(draft, chart);
          const debit = entry.lines.reduce((s, l) => s + l.debitMinor, 0);
          const credit = entry.lines.reduce((s, l) => s + l.creditMinor, 0);
          expect(debit).toBe(credit);
          expect(debit).toBe(amounts.reduce((s, a) => s + a.valueMinor, 0));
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

  it('bills and payments balance', () => {
    const bill = supplierBillEntry({
      ...base,
      billId: 'b1',
      supplierName: 'CleanCo',
      description: 'Sanitiser',
      amountMinor: 4_500,
      expenseAccountId: 'exp',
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
