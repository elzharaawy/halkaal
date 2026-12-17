import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  add,
  allocate,
  format,
  money,
  MoneyError,
  multiply,
  negate,
  roundHalfEven,
  subtract,
  sum,
} from './money';

describe('money', () => {
  it('only accepts safe integers of minor units', () => {
    expect(money(1250).amountMinor).toBe(1250);
    expect(() => money(12.5)).toThrow(MoneyError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1)).toThrow(MoneyError);
    expect(() => money(Number.NaN)).toThrow(MoneyError);
  });

  it('adds, subtracts and negates', () => {
    expect(add(money(150), money(275)).amountMinor).toBe(425);
    expect(subtract(money(150), money(275)).amountMinor).toBe(-125);
    expect(negate(money(150)).amountMinor).toBe(-150);
    expect(sum([money(1), money(2), money(3)]).amountMinor).toBe(6);
  });

  it('rounds half to even', () => {
    expect(roundHalfEven(2.5)).toBe(2);
    expect(roundHalfEven(3.5)).toBe(4);
    expect(roundHalfEven(-2.5)).toBe(-2);
    expect(roundHalfEven(2.4)).toBe(2);
    expect(roundHalfEven(2.6)).toBe(3);
  });

  it('multiplies with rounding (VAT at 20%)', () => {
    expect(multiply(money(1999), 0.2).amountMinor).toBe(400);
    expect(multiply(money(250), 3).amountMinor).toBe(750);
  });

  it('allocates without losing pennies', () => {
    expect(allocate(money(100), [1, 1, 1]).map((m) => m.amountMinor)).toEqual([34, 33, 33]);
    expect(allocate(money(-100), [1, 1, 1]).map((m) => m.amountMinor)).toEqual([-34, -33, -33]);
    expect(allocate(money(5), [3, 7]).map((m) => m.amountMinor)).toEqual([2, 3]);
  });

  it('allocation always sums to the original amount (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
        fc
          .array(fc.integer({ min: 0, max: 1000 }), { minLength: 1, maxLength: 12 })
          .filter((r) => r.some((x) => x > 0)),
        (amount, ratios) => {
          const parts = allocate(money(amount), ratios);
          expect(parts.reduce((s, p) => s + p.amountMinor, 0)).toBe(amount);
        },
      ),
    );
  });

  it('formats GBP', () => {
    expect(format(money(123456))).toBe('£1,234.56');
    expect(format(money(-5))).toBe('-£0.05');
  });
});
