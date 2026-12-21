import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cardSettlementEntry,
  depositEntry,
  openDays,
  salesTaxPaymentEntry,
  shiftTakingsEntry,
  tipPayoutEntry,
} from './bank';
import { cashMovementEntry, cashOverShortEntry } from './cash';
import { post } from './post';
import type { Account, JournalEntryDraft } from './types';

const BIZ = '01900000-0000-7000-8000-000000000002';
const base = {
  orgId: '01900000-0000-7000-8000-000000000001',
  businessId: BIZ,
  locationId: '01900000-0000-7000-8000-000000000003',
  entryDate: '2026-12-21',
  currency: 'USD' as const,
};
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
  acc('cash', '1000', 'asset'),
  acc('card', '1010', 'asset'),
  acc('transit', '1020', 'asset'),
  acc('bank', '1100', 'asset'),
  acc('tax', '2100', 'liability'),
  acc('tips', '2200', 'liability'),
  acc('over', '6100', 'expense'),
  acc('paidout', '6200', 'expense'),
  acc('fees', '6400', 'expense'),
];
/** Debit minus credit per account; every entry must post. */
function balances(entries: (JournalEntryDraft | null)[]) {
  const out: Record<string, number> = {};
  for (const e of entries) {
    if (!e) continue;
    for (const l of post(e, chart).lines)
      out[l.accountId] = (out[l.accountId] ?? 0) + l.debitMinor - l.creditMinor;
  }
  return out;
}
const takings = (countedMinor: number, floatMinor: number) =>
  shiftTakingsEntry({
    ...base,
    shiftId: 's',
    drawerName: 'Drawer 1',
    countedMinor,
    floatMinor,
    cashAccountId: 'cash',
    transitAccountId: 'transit',
  });
const cents = (max = 5_000_000) => fc.integer({ min: 0, max });

describe('a closed drawer', () => {
  it('leaves nothing in cash on hand, whatever happened in the shift (invariant 7)', () => {
    fc.assert(
      fc.property(
        cents(50_000),
        fc.array(fc.integer({ min: 1, max: 90_000 }), { maxLength: 6 }),
        fc.array(fc.integer({ min: 1, max: 9_000 }), { maxLength: 6 }),
        cents(200_000),
        (float, ins, outs, counted) => {
          const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
          const expected = float + sum(ins) - sum(outs);
          const move = (kind: 'in' | 'out') => (amountMinor: number, i: number) =>
            cashMovementEntry({
              ...base,
              movementId: `${kind}${i}`,
              kind,
              amountMinor,
              reason: 'x',
              cashAccountId: 'cash',
              cashInAccountId: 'transit',
              paidOutAccountId: 'paidout',
            });
          const b = balances([
            ...ins.map(move('in')),
            ...outs.map(move('out')),
            cashOverShortEntry({
              ...base,
              shiftId: 's',
              drawerName: 'Drawer 1',
              differenceMinor: counted - expected,
              cashAccountId: 'cash',
              overShortAccountId: 'over',
            }),
            takings(counted, float),
          ]);
          expect(b.cash ?? 0).toBe(0);
        },
      ),
    );
  });

  it('posts nothing at the float, and takes from transit below it', () => {
    expect(takings(20_000, 20_000)).toBeNull();
    expect(balances([takings(18_000, 20_000)])).toEqual({ cash: 2_000, transit: -2_000 });
  });
});

describe('to and from the bank', () => {
  it('a deposit clears cash in transit; a payout clears card clearing and books the fees', () => {
    expect(
      balances([
        depositEntry({
          ...base,
          depositId: 'd',
          amountMinor: 182_000,
          slipNumber: '88',
          bankAccountId: 'bank',
          transitAccountId: 'transit',
        }),
        cardSettlementEntry({
          ...base,
          settlementId: 'c',
          grossMinor: 341_210,
          feesMinor: 7_336,
          bankAccountId: 'bank',
          feesAccountId: 'fees',
          clearingAccountId: 'card',
        }),
      ]),
    ).toEqual({ bank: 182_000 + 333_874, transit: -182_000, fees: 7_336, card: -341_210 });
  });

  it('takes payouts with no fees or all fees, and refuses more fees than sales', () => {
    const settle = (grossMinor: number, feesMinor: number) =>
      cardSettlementEntry({
        ...base,
        settlementId: 'c',
        grossMinor,
        feesMinor,
        bankAccountId: 'bank',
        feesAccountId: 'fees',
        clearingAccountId: 'card',
      });
    expect(balances([settle(100, 0)])).toEqual({ bank: 100, card: -100 });
    expect(balances([settle(100, 100)])).toEqual({ fees: 100, card: -100 });
    expect(() => settle(100, 101)).toThrow('Fees');
    expect(() => settle(0, 0)).toThrow('payout');
  });

  it('tax and tip payments settle what is owed, never an expense', () => {
    expect(
      balances([
        salesTaxPaymentEntry({
          ...base,
          locationId: null,
          paymentId: 't',
          amountMinor: 647_058,
          periodLabel: 'November 2026',
          taxAccountId: 'tax',
          bankAccountId: 'bank',
        }),
        tipPayoutEntry({
          ...base,
          payoutId: 'p',
          amountMinor: 14_210,
          staffName: 'Marco Rossi',
          tipsAccountId: 'tips',
          paidFromAccountId: 'cash',
        }),
      ]),
    ).toEqual({ tax: 647_058, bank: -647_058, tips: 14_210, cash: -14_210 });
  });
});

describe('openDays', () => {
  it('pays the oldest days first, a negative day counting as paid', () => {
    const days = [
      { day: '2026-12-20', amountMinor: 5_000 },
      { day: '2026-12-18', amountMinor: 3_000 },
      { day: '2026-12-19', amountMinor: -1_000 },
    ];
    expect(openDays(days, 3_500)).toEqual([{ day: '2026-12-20', amountMinor: 3_500 }]);
    expect(openDays(days, 7_000)).toEqual([]);
  });

  it('adds up to the balance, or to nothing when more was settled', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -10_000, max: 50_000 }), { maxLength: 30 }),
        cents(500_000),
        (amounts, settled) => {
          const days = amounts.map((amountMinor, i) => ({
            day: `2026-10-${String(i + 1).padStart(2, '0')}`,
            amountMinor,
          }));
          const balance = amounts.reduce((s, a) => s + a, 0) - settled;
          const open = openDays(days, settled).reduce((s, d) => s + d.amountMinor, 0);
          expect(open).toBe(Math.max(balance, 0));
        },
      ),
    );
  });
});
