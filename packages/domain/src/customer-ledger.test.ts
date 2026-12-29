import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addLedgers, ledgerEffect, ledgerOf, LEDGER_KINDS } from './customer-ledger';
import { addDays } from './report-schemas';
import { AGE_GROUPS, ageGroup, agingOf } from './supplier-aging';

const START = '2026-11-01';
const days = fc.integer({ min: 0, max: 90 }).map((n) => addDays(START, n));
const movement = fc.record({
  day: days,
  kind: fc.constantFrom(...LEDGER_KINDS),
  amountMinor: fc.integer({ min: -1_000_000, max: 1_000_000 }),
});
const movements = fc.array(movement, { maxLength: 40 });

describe('customer ledger', () => {
  it('one guest over a month end, to the cent', () => {
    const all = [
      { day: '2026-11-10', kind: 'bill', amountMinor: 12_000 },
      { day: '2026-12-04', kind: 'bill', amountMinor: 5_444 },
      { day: '2026-12-09', kind: 'refund', amountMinor: 1_000 },
      { day: '2026-12-20', kind: 'payment', amountMinor: 10_000 },
      { day: '2027-01-02', kind: 'payment', amountMinor: -10_000 },
    ] as const;
    expect(ledgerOf(all, '2026-12-01', '2026-12-31')).toEqual({
      openingMinor: 12_000,
      chargedMinor: 5_444,
      refundedMinor: 1_000,
      paidMinor: 10_000,
      writtenOffMinor: 0,
      paidBackMinor: 0,
      movedMinor: 0,
      closingMinor: 6_444,
    });
    // Undone in January: December keeps its figures, January takes the payment back.
    expect(ledgerOf(all, '2027-01-01', '2027-01-31')).toMatchObject({
      openingMinor: 6_444,
      paidMinor: -10_000,
      closingMinor: 16_444,
    });
  });

  it('opening and movements make the closing, which opens the next period', () => {
    fc.assert(
      fc.property(movements, days, days, (all, a, b) => {
        const [from, to] = a < b ? [a, b] : [b, a];
        const l = ledgerOf(all, from, to);
        expect(l.closingMinor).toBe(
          l.openingMinor +
            l.chargedMinor -
            l.refundedMinor -
            l.paidMinor -
            l.writtenOffMinor +
            l.paidBackMinor +
            l.movedMinor,
        );
        expect(ledgerOf(all, addDays(to, 1), '2027-12-31').openingMinor).toBe(l.closingMinor);
        expect(l.closingMinor).toBe(
          all.filter((m) => m.day <= to).reduce((n, m) => n + ledgerEffect(m), 0),
        );
      }),
    );
  });

  it('customers add up to the ledger of all of them', () => {
    fc.assert(
      fc.property(fc.array(movements, { maxLength: 6 }), (people) => {
        expect(addLedgers(people.map((p) => ledgerOf(p, '2026-12-01', '2026-12-31')))).toEqual(
          ledgerOf(people.flat(), '2026-12-01', '2026-12-31'),
        );
      }),
    );
  });
});

describe('bills by age', () => {
  it('counts from the due date; due today is not late', () => {
    const at = (late: number) => ageGroup(addDays('2026-12-28', -late), '2026-12-28');
    expect([-5, 0, 1, 30, 31, 60, 61, 90, 91, 400].map(at)).toEqual([
      'notDue',
      'notDue',
      'd1to30',
      'd1to30',
      'd31to60',
      'd31to60',
      'd61to90',
      'd61to90',
      'over90',
      'over90',
    ]);
  });

  it('the five groups add up to what is unpaid', () => {
    const bill = fc.record({
      due: days,
      unpaidMinor: fc.integer({ min: -100_000, max: 100_000_000 }),
    });
    fc.assert(
      fc.property(fc.array(bill), days, (bills, today) => {
        const a = agingOf(
          bills.map((b) => ({ group: ageGroup(b.due, today), unpaidMinor: b.unpaidMinor })),
        );
        const unpaid = bills.reduce((n, b) => n + b.unpaidMinor, 0);
        expect(AGE_GROUPS.reduce((n, g) => n + a[g], 0)).toBe(unpaid);
        expect(a.totalMinor).toBe(unpaid);
      }),
    );
  });
});
