import type { Payment, PosCredit } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkCredit, heldOn, refundTenders, type RefundPart } from './payments';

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
    expect(code(() => checkCredit(null, 1, 'manager'))).toBe('NO_CREDIT_ACCOUNT');
    expect(code(() => checkCredit(credit, 1_000, 'none'))).toBe('ok');
    for (const over of [{ owedMinor: 1 }, { hold: 'by_hand' }, { mayBeOld: true }] as const) {
      const c = { ...credit, ...over };
      expect(code(() => checkCredit(c, 1_000, 'none'))).toBe('APPROVAL_REQUIRED');
      expect(code(() => checkCredit(c, 1_000, 'manager'))).toBe('ok');
    }
  });

  it('on a staff account always asks a manager who is somebody else, and stops at the limit', () => {
    const credit: PosCredit = {
      owedMinor: 0,
      limitMinor: 1_000,
      hold: null,
      mayBeOld: false,
      staff: { state: 'open', shown: true },
    };
    const how = (over: Partial<PosCredit>, who: 'none' | 'manager' | 'own', amount = 1_000) =>
      code(() => checkCredit({ ...credit, ...over }, amount, who));
    expect(how({}, 'none')).toBe('APPROVAL_REQUIRED');
    expect(how({}, 'own')).toBe('OWN_CREDIT');
    expect(how({}, 'manager')).toBe('ok');
    // The Relay may not know the last bills: a manager was asked anyway.
    expect(how({ mayBeOld: true }, 'manager')).toBe('ok');
    expect(how({ owedMinor: 1 }, 'manager')).toBe('OVER_LIMIT');
    expect(how({ hold: 'late' }, 'manager')).toBe('ON_HOLD');
    expect(how({ staff: { state: 'off', shown: true } }, 'manager')).toBe('STAFF_CREDIT_OFF');
    expect(how({ staff: { state: 'left', shown: true } }, 'manager')).toBe('STAFF_LEFT');
  });

  it('keeps money and accounts of a bill apart, refunds taken off', () => {
    const payments = [
      pay('cash', 1_000, { tipMinor: 200 }),
      pay('account', 3_000, { customerId: DANA }),
      pay('account', 500, { customerId: DANA, kind: 'refund' }),
    ];
    expect(heldOn({ payments })).toEqual({
      moneyMinor: 1_000,
      tipsMinor: 200,
      accounts: new Map([[DANA, 2_500]]),
    });
  });

  const part = (id: string, quantity: number, netMinor: number, taxMinor = 0, discountMinor = 0) =>
    ({ line: { id }, quantity, netMinor, taxMinor, discountMinor }) as unknown as RefundPart;
  const planOf = (parts: RefundPart[], tipMinor = 0) => ({
    parts,
    amountMinor: parts.reduce((n, p) => n + p.netMinor + p.taxMinor, 0),
    tipMinor,
  });
  const brief = (t: ReturnType<typeof refundTenders>) =>
    t.map((x) => [x.method, x.customerId, x.amountMinor, x.tipMinor]);

  it('gives a refund back the way the bill was paid', () => {
    const split = {
      payments: [
        pay('card', 1_000, { tipMinor: 150 }),
        pay('account', 2_000, { customerId: DANA }),
        pay('account', 3_000, { customerId: LENA }),
      ],
    };
    const of = (n: number, tip = 0) => planOf([part('a', 1, n)], tip);
    expect(brief(refundTenders(split, of(1_000), { method: 'card' }))).toEqual([
      ['card', null, 1_000, 0],
    ]);
    // One dish more than the money: the rest comes off the accounts, never out of the drawer.
    expect(brief(refundTenders(split, of(6_000, 150), { method: 'cash' }))).toEqual([
      ['cash', null, 1_000, 150],
      ['account', LENA, 3_000, 0],
      ['account', DANA, 2_000, 0],
    ]);
    expect(brief(refundTenders(split, of(2_500), { method: 'account', customerId: DANA }))).toEqual(
      [
        ['account', DANA, 2_000, 0],
        ['account', LENA, 500, 0],
      ],
    );
    expect(code(() => refundTenders(split, of(5_001), { method: 'account' }))).toBe(
      'REFUND_TO_MONEY',
    );
    expect(code(() => refundTenders(split, of(100, 150), { method: 'account' }))).toBe(
      'REFUND_TO_MONEY',
    );
    const owed = { payments: [pay('account', 2_000, { customerId: DANA })] };
    expect(code(() => refundTenders(owed, of(1), { method: 'cash' }))).toBe('REFUND_TO_ACCOUNT');
    // A bill without an account is as before: card taken, cash given back.
    const card = { payments: [pay('card', 1_000)] };
    expect(brief(refundTenders(card, of(1_000), { method: 'cash' }))).toEqual([
      ['cash', null, 1_000, 0],
    ]);
    expect(code(() => refundTenders(card, of(1), { method: 'account' }))).toBe('NOT_ON_ACCOUNT');
  });

  it('gives back the tip alone in money when the bill itself was on an account', () => {
    const payments = [
      pay('cash', 500, { tipMinor: 200 }),
      pay('cash', 500, { kind: 'refund' }),
      pay('account', 1_000, { customerId: DANA }),
    ];
    const t = refundTenders({ payments }, planOf([part('a', 1, 1_000)], 200), { method: 'cash' });
    expect(brief(t)).toEqual([
      ['cash', null, 0, 200],
      ['account', DANA, 1_000, 0],
    ]);
    expect(t.map((x) => x.parts.length)).toEqual([0, 1]);
  });

  it('divides the items to the cent: nothing lost, nothing negative, each item counted once', () => {
    const line = fc.record({
      quantity: fc.integer({ min: 1, max: 5 }),
      net: fc.integer({ min: 1, max: 20_000 }),
      tax: fc.integer({ min: 0, max: 2_000 }),
      off: fc.integer({ min: 0, max: 3_000 }),
    });
    fc.assert(
      fc.property(
        fc.array(line, { minLength: 1, maxLength: 6 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (lines, x, y) => {
          const plan = planOf(lines.map((l, i) => part(`${i}`, l.quantity, l.net, l.tax, l.off)));
          const money = Math.floor(plan.amountMinor * x);
          const dana = Math.floor((plan.amountMinor - money) * y);
          const lena = plan.amountMinor - money - dana;
          const payments = [
            ...(money ? [pay('cash', money)] : []),
            ...(dana ? [pay('account', dana, { customerId: DANA })] : []),
            ...(lena ? [pay('account', lena, { customerId: LENA })] : []),
          ];
          const tenders = refundTenders({ payments }, plan, { method: money ? 'cash' : 'account' });
          const pieces = tenders.flatMap((t) => t.parts);
          for (const t of tenders)
            expect(t.parts.reduce((n, p) => n + p.netMinor + p.taxMinor, 0)).toBe(t.amountMinor);
          for (const p of pieces)
            expect(
              Math.min(p.quantity, p.netMinor, p.taxMinor, p.discountMinor),
            ).toBeGreaterThanOrEqual(0);
          for (const whole of plan.parts)
            for (const key of ['quantity', 'netMinor', 'taxMinor', 'discountMinor'] as const)
              expect(
                pieces.filter((p) => p.line.id === whole.line.id).reduce((n, p) => n + p[key], 0),
              ).toBe(whole[key]);
          // Everything is back: nobody owes, nobody is in credit.
          const after = heldOn({
            payments: [
              ...payments,
              ...tenders.map((t) =>
                pay(t.method, t.amountMinor, { kind: 'refund', customerId: t.customerId }),
              ),
            ],
          });
          expect(after.moneyMinor).toBe(0);
          expect([...after.accounts.values()].every((n) => n === 0)).toBe(true);
        },
      ),
    );
  });
});
