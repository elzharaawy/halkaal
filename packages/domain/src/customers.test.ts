import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  creditAging,
  creditHold,
  creditPaymentInputSchema,
  creditProblems,
  creditProblemText,
  matchesCustomer,
  newCustomerSchema,
  phoneEndOf,
  planCreditPayment,
  settleCredit,
  type CreditBill,
  type PosCredit,
} from './customers';

const bill = (n: number, dueOn: string, chargedMinor: number, refundedMinor = 0): CreditBill => ({
  orderId: `o${n}`,
  at: `2026-11-0${n}T12:00:00.000Z`,
  dueOn,
  chargedMinor,
  refundedMinor,
});
const credit = (over: Partial<PosCredit> = {}): PosCredit => ({
  owedMinor: 5_000,
  limitMinor: 10_000,
  hold: null,
  mayBeOld: false,
  ...over,
});

describe('what a guest owes', () => {
  it('pays the oldest due bill first, whatever order the bills come in', () => {
    const s = settleCredit(
      [bill(1, '2026-12-20', 3_000), bill(2, '2026-12-01', 2_000), bill(3, '2026-12-31', 1_000)],
      2_500,
    );
    expect(s.owedMinor).toBe(3_500);
    expect(s.bills.map((b) => [b.orderId, b.leftMinor])).toEqual([
      ['o2', 0],
      ['o1', 2_500],
      ['o3', 1_000],
    ]);
    expect(planCreditPayment(s.bills, 3_000).map((b) => [b.orderId, b.paysMinor])).toEqual([
      ['o1', 2_500],
      ['o3', 500],
    ]);
  });

  it('gives a refund to its own bill, and what was already paid to the others', () => {
    // o1 was paid in full, then refunded in full: that money now pays o2.
    const s = settleCredit(
      [bill(1, '2026-12-01', 1_000, 1_000), bill(2, '2026-12-02', 1_500)],
      1_000,
    );
    expect(s.owedMinor).toBe(500);
    expect(s.bills.map((b) => b.leftMinor)).toEqual([0, 500]);
  });

  it('always adds up: what is left on the bills is what is owed, or the guest is in credit', () => {
    const amount = fc.integer({ min: 0, max: 100_000 });
    const bills = fc.array(
      fc.tuple(amount, amount, fc.integer({ min: 1, max: 28 })).map(([c, r, d]) => ({
        ...bill(1, `2026-12-${String(d).padStart(2, '0')}`, c, Math.min(c, r)),
        orderId: `${c}-${r}-${d}`,
      })),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(bills, amount, (list, paid) => {
        const s = settleCredit(list, paid);
        const left = s.bills.reduce((n, b) => n + b.leftMinor, 0);
        expect(left).toBe(Math.max(0, s.owedMinor));
        const aging = creditAging(s.bills, '2026-12-15');
        expect(aging.notDueMinor + aging.lateMinor + aging.veryLateMinor).toBe(left);
      }),
    );
  });

  it('is late from the day after it is due, and very late past 30 days', () => {
    const left = (dueOn: string) => ({ dueOn, leftMinor: 100 });
    expect(
      creditAging(
        [left('2026-12-31'), left('2026-12-30'), left('2026-12-01'), left('2026-11-30')],
        '2026-12-31',
      ),
    ).toEqual({ notDueMinor: 100, lateMinor: 200, veryLateMinor: 100 });
  });
});

describe('when a manager is needed', () => {
  it('holds an account by hand, or by itself on the day its oldest bill is late enough', () => {
    const a = { heldByHand: false, oldestDueOn: '2026-12-01', holdDays: 30 };
    expect(creditHold({ ...a, today: '2026-12-30' })).toBeNull();
    expect(creditHold({ ...a, today: '2026-12-31' })).toBe('late');
    expect(creditHold({ ...a, holdDays: null, today: '2027-12-31' })).toBeNull();
    expect(creditHold({ ...a, oldestDueOn: null, today: '2027-12-31' })).toBeNull();
    expect(creditHold({ ...a, heldByHand: true, today: '2026-12-01' })).toBe('by_hand');
  });

  it('lets staff go up to the limit and not a cent past it', () => {
    expect(creditProblems(credit(), 5_000)).toEqual([]);
    expect(creditProblems(credit(), 5_001)).toEqual(['limit']);
    const all = credit({ hold: 'late', mayBeOld: true });
    expect(creditProblems(all, 9_000)).toEqual(['hold', 'limit', 'old']);
    expect(creditProblemText('limit', all)).toBe('it goes over the $100.00 limit');
  });
});

describe('customer details', () => {
  it('are taken only with their agreement', () => {
    expect(newCustomerSchema.safeParse({ name: 'Dana' }).success).toBe(false);
    expect(newCustomerSchema.safeParse({ name: 'Dana', consent: true }).success).toBe(true);
    expect(newCustomerSchema.safeParse({ name: 'D', consent: true, phone: '123' }).success).toBe(
      false,
    );
  });

  it('are found by words of the name or digits of the phone', () => {
    const c = { name: 'Dana Whitfield', phone: '(212) 555-0142' };
    expect(matchesCustomer(c, 'whit dana')).toBe(true);
    expect(matchesCustomer(c, '555 01')).toBe(true);
    expect(matchesCustomer(c, '42')).toBe(false); // too few digits to mean a phone
    expect(matchesCustomer(c, 'marco')).toBe(false);
    expect(phoneEndOf(c.phone)).toBe('0142');
    expect(phoneEndOf(null)).toBeNull();
  });

  it('never take a card number with a payment', () => {
    const pay = {
      id: '01900000-0000-7000-8000-000000000001',
      amountMinor: 100,
      paidOn: '2026-12-01',
      method: 'card',
      locationId: '01900000-0000-7000-8000-000000000002',
    };
    const parse = (reference: string) =>
      creditPaymentInputSchema.safeParse({ ...pay, reference }).success;
    expect(parse('A12345')).toBe(true);
    expect(parse('4111 1111 1111 1111')).toBe(false);
  });
});
