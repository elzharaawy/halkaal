import type { Payment, PosCredit } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { checkCredit, heldOn, refundTarget } from './payments';

const DANA = 'dana';
const LENA = 'lena';
const pay = (method: Payment['method'], amountMinor: number, extra: Partial<Payment> = {}) =>
  ({ kind: 'payment', method, amountMinor, tipMinor: 0, customerId: null, ...extra }) as never;
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return (e as { code: string }).code;
  }
};

describe('guest credit rules', () => {
  it('needs an account, and a manager when anything is off', () => {
    const credit: PosCredit = { owedMinor: 0, limitMinor: 1_000, hold: null, mayBeOld: false };
    expect(code(() => checkCredit(null, 1, true))).toBe('NO_CREDIT_ACCOUNT');
    expect(code(() => checkCredit(credit, 1_000, false))).toBe('ok');
    for (const over of [{ owedMinor: 1 }, { hold: 'by_hand' }, { mayBeOld: true }] as const) {
      const c = { ...credit, ...over };
      expect(code(() => checkCredit(c, 1_000, false))).toBe('APPROVAL_REQUIRED');
      expect(code(() => checkCredit(c, 1_000, true))).toBe('ok');
    }
  });

  it('keeps money and accounts of a bill apart, refunds taken off', () => {
    const payments = [
      pay('cash', 1_000, { tipMinor: 200 }),
      pay('account', 3_000, { customerId: DANA }),
      pay('account', 500, { customerId: DANA, kind: 'refund' }),
    ];
    expect(heldOn({ payments })).toEqual({
      moneyMinor: 1_200,
      accounts: new Map([[DANA, 2_500]]),
    });
  });

  it('never gives back in money what is only owed', () => {
    const split = {
      payments: [
        pay('card', 1_000),
        pay('account', 2_000, { customerId: DANA }),
        pay('account', 3_000, { customerId: LENA }),
      ],
    };
    expect(refundTarget(split, 'card', 1_000)).toBeNull();
    expect(code(() => refundTarget(split, 'cash', 1_001))).toBe('REFUND_TO_ACCOUNT');
    expect(refundTarget(split, 'account', 1_001)).toBe(LENA);
    // A bill without an account is as before: card taken, cash given back.
    const card = { payments: [pay('card', 1_000)] };
    expect(refundTarget(card, 'cash', 1_000)).toBeNull();
    expect(code(() => refundTarget(card, 'account', 1_000))).toBe('NOT_ON_ACCOUNT');
  });
});
