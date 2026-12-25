import { computeTax } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LedgerError } from './errors';
import { post } from './post';
import { refundEntry, saleEntry, type SaleLine } from './sale';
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
const cash = acc('cash', '1000', 'asset');
const card = acc('card', '1010', 'asset');
const tax = acc('tax', '2100', 'liability');
const food = acc('food', '4000', 'revenue');
const drink = acc('drink', '4010', 'revenue');
const tipsPayable = acc('tips', '2200', 'liability');
const chart = [cash, card, tax, tipsPayable, food, drink];

const RATE = 88_750; // 8.875%

/** Build ledger lines from menu prices the way the order code does. */
function lines(
  items: readonly { account: string; price: number; qty: number; rate: number }[],
): SaleLine[] {
  return items.map((i) => {
    const t = computeTax(i.price * i.qty, i.rate);
    return { revenueAccountId: i.account, netMinor: t.netMinor, taxMinor: t.taxMinor };
  });
}
const gross = (ls: readonly SaleLine[]) => ls.reduce((s, l) => s + l.netMinor + l.taxMinor, 0);

const base = {
  orgId: ORG,
  businessId: BIZ,
  entryDate: '2026-12-18',
  currency: 'USD' as const,
  orderId: 'order-1',
  orderLabel: '#12',
  taxAccountId: tax.id,
};

describe('saleEntry', () => {
  it('adds 8.875% sales tax on top of $18 + $4', () => {
    const ls = lines([
      { account: food.id, price: 1800, qty: 1, rate: RATE },
      { account: drink.id, price: 400, qty: 2, rate: RATE },
    ]);
    // 1800 -> 160 tax ; 800 -> 71 tax ; total 2600 + 231 = 2831
    expect(gross(ls)).toBe(2831);
    const entry = saleEntry({
      ...base,
      lines: ls,
      tenders: [{ accountId: card.id, amountMinor: 2831 }],
    });
    const posted = post(entry, chart);
    expect(posted.totalMinor).toBe(2831);
    expect(entry.lines).toEqual([
      { accountId: 'card', debitMinor: 2831 },
      { accountId: 'food', creditMinor: 1800 },
      { accountId: 'drink', creditMinor: 800 },
      { accountId: 'tax', creditMinor: 231 },
    ]);
  });

  it('skips the tax line for a zero-rated sale and supports split tenders', () => {
    const ls = lines([{ account: food.id, price: 1000, qty: 1, rate: 0 }]);
    const entry = saleEntry({
      ...base,
      lines: ls,
      tenders: [
        { accountId: cash.id, amountMinor: 400 },
        { accountId: card.id, amountMinor: 600 },
      ],
    });
    post(entry, chart);
    expect(entry.lines.map((l) => l.accountId)).toEqual(['cash', 'card', 'food']);
  });

  it('refuses payments that do not match the total, and empty sales', () => {
    const ls = lines([{ account: food.id, price: 1000, qty: 1, rate: RATE }]);
    expect(() =>
      saleEntry({ ...base, lines: ls, tenders: [{ accountId: cash.id, amountMinor: 1000 }] }),
    ).toThrow(LedgerError);
    expect(() => saleEntry({ ...base, lines: [], tenders: [] })).toThrow(/zero sale/);
  });

  it('always balances to the cent, whatever the prices, rates and payment split', () => {
    const item = fc.record({
      account: fc.constantFrom(food.id, drink.id),
      price: fc.integer({ min: 0, max: 500_000 }),
      qty: fc.integer({ min: 1, max: 20 }),
      rate: fc.constantFrom(0, 50_000, 88_750, 200_000, 123_456),
    });
    fc.assert(
      fc.property(
        fc.array(item, { minLength: 1, maxLength: 15 }),
        fc.integer({ min: 1, max: 4 }),
        (items, ways) => {
          const ls = lines(items);
          const total = gross(ls);
          fc.pre(total > 0);
          // split the payment across up to 4 tenders, the last one takes the remainder
          const tenders = Array.from({ length: ways }, (_, i) => ({
            accountId: i % 2 === 0 ? card.id : cash.id,
            amountMinor:
              i < ways - 1
                ? Math.floor(total / ways)
                : total - Math.floor(total / ways) * (ways - 1),
          }));
          const posted = post(saleEntry({ ...base, lines: ls, tenders }), chart);
          const debits = posted.lines.reduce((s, l) => s + l.debitMinor, 0);
          const credits = posted.lines.reduce((s, l) => s + l.creditMinor, 0);
          expect(debits).toBe(credits);
          expect(debits).toBe(total);
          // credits are exactly sales plus tax
          const taxCredit = posted.lines.find((l) => l.accountId === tax.id)?.creditMinor ?? 0;
          expect(taxCredit).toBe(ls.reduce((s, l) => s + l.taxMinor, 0));
          // the customer pays the menu prices plus tax, nothing else
          expect(total).toBe(
            items.reduce((s, i) => s + i.price * i.qty, 0) + ls.reduce((s, l) => s + l.taxMinor, 0),
          );
        },
      ),
    );
  });

  it('credits tips to tips payable, never to sales', () => {
    const ls = lines([{ account: food.id, price: 2000, qty: 1, rate: RATE }]); // $21.78
    const entry = post(
      saleEntry({
        ...base,
        lines: ls,
        tenders: [{ accountId: card.id, amountMinor: 2178 + 400 }],
        tips: { accountId: tipsPayable.id, amountMinor: 400 },
      }),
      chart,
    );
    const credit = (id: string) => entry.lines.find((l) => l.accountId === id)?.creditMinor;
    expect(credit(tipsPayable.id)).toBe(400);
    expect(credit(food.id)).toBe(2000);
    expect(credit(tax.id)).toBe(178);
    // Tenders must cover the tips as well.
    expect(() =>
      saleEntry({
        ...base,
        lines: ls,
        tenders: [{ accountId: card.id, amountMinor: 2178 }],
        tips: { accountId: tipsPayable.id, amountMinor: 400 },
      }),
    ).toThrow(/plus tips/);
  });

  it('balances with any tip', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (price, tip) => {
          const ls = lines([{ account: food.id, price, qty: 1, rate: RATE }]);
          const posted = post(
            saleEntry({
              ...base,
              lines: ls,
              tenders: [{ accountId: cash.id, amountMinor: gross(ls) + tip }],
              tips: { accountId: tipsPayable.id, amountMinor: tip },
            }),
            chart,
          );
          const debits = posted.lines.reduce((s, l) => s + l.debitMinor, 0);
          const credits = posted.lines.reduce((s, l) => s + l.creditMinor, 0);
          expect(debits).toBe(credits);
          expect(debits).toBe(gross(ls) + tip);
        },
      ),
    );
  });

  it('refunds as the mirror of the sale: sales, tax and tips debited, the tender credited', () => {
    const ls = lines([{ account: food.id, price: 2000, qty: 1, rate: RATE }]);
    const entry = post(
      refundEntry({
        ...base,
        refundId: 'refund-1',
        refundLabel: '#12 item',
        lines: ls,
        tenders: [{ accountId: cash.id, amountMinor: 2178 + 400 }],
        tips: { accountId: tipsPayable.id, amountMinor: 400 },
      }),
      chart,
    );
    const by = (id: string) => entry.lines.find((l) => l.accountId === id)!;
    expect(by(food.id)).toMatchObject({ debitMinor: 2000, creditMinor: 0 });
    expect(by(tax.id)).toMatchObject({ debitMinor: 178, creditMinor: 0 });
    expect(by(tipsPayable.id)).toMatchObject({ debitMinor: 400, creditMinor: 0 });
    expect(by(cash.id)).toMatchObject({ debitMinor: 0, creditMinor: 2578 });
    expect(entry).toMatchObject({ sourceType: 'refund', sourceId: 'refund-1' });
  });
});
