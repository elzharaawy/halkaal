import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isOldRate,
  isRateJump,
  MAX_RATE_MILLI,
  RATE_STEPS,
  rateText,
  readRate,
  secondAmount,
  secondLine,
  secondOf,
  type PrintRate,
} from './second-currency';

const rate = (rateMilli: number, step: PrintRate['step'] = 1): PrintRate => ({
  currency: 'SOS',
  rateMilli,
  step,
});

describe('the second amount on a bill', () => {
  it('is worked out by hand for each rounding', () => {
    // $57.70 × 571.5 = 32,975.55 shillings.
    expect(RATE_STEPS.map((step) => secondAmount(5770, rate(571_500, step)))).toEqual([
      32_976, 32_980, 33_000, 33_000, 33_000, 33_000, 35_000,
    ]);
  });

  it('rounds a half to the even step', () => {
    // $1.00 at 250 and at 350, to the nearest 100: 2.5 and 3.5 steps.
    expect(secondAmount(100, rate(250_000, 100))).toBe(200);
    expect(secondAmount(100, rate(350_000, 100))).toBe(400);
    expect(secondAmount(100, rate(250_001, 100))).toBe(300);
  });

  it('is within half a step of rate × total, a whole number of steps, and never goes down as the bill grows', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 1, max: MAX_RATE_MILLI }),
        fc.constantFrom(...RATE_STEPS),
        (total, milli, step) => {
          const amount = secondAmount(total, rate(milli, step));
          expect(amount % step).toBe(0);
          const off = BigInt(amount) * 100_000n - BigInt(total) * BigInt(milli);
          expect((off < 0n ? -off : off) * 2n <= 100_000n * BigInt(step)).toBe(true);
          expect(secondAmount(total + 1, rate(milli, step))).toBeGreaterThanOrEqual(amount);
        },
      ),
    );
  });

  it('has no line without a rate, or on a bill of nothing', () => {
    expect(secondOf(5770, null, false)).toBeNull();
    expect(secondOf(0, rate(571_500), true)).toBeNull();
    expect(secondOf(5770, rate(571_500, 100), true)).toEqual({
      currency: 'SOS',
      amount: 33_000,
      rateMilli: 571_500,
      kept: true,
    });
  });

  it('is written with plain letters only', () => {
    const line = secondLine({ currency: 'SOS', amount: 1_234_500, rateMilli: 10_250_125 });
    expect(line).toBe('about SOS 1,234,500 (rate 10,250.125)');
    expect(line).toMatch(/^[ -~]+$/);
  });
});

describe('a typed rate', () => {
  it('is read to the thousandth, and nothing else is', () => {
    expect(['571.5', ' 10,250 ', '0.001', '1000000', '7'].map(readRate)).toEqual([
      571_500,
      10_250_000,
      1,
      MAX_RATE_MILLI,
      7000,
    ]);
    for (const bad of [
      '',
      '0',
      '0.000',
      '-5',
      '571,5',
      '1.2345',
      '1e3',
      '1,00',
      '1000001',
      'SOS 5',
    ])
      expect(readRate(bad), bad).toBeNull();
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_RATE_MILLI }), (milli) => {
        expect(readRate(rateText(milli))).toBe(milli);
      }),
    );
  });

  it('is asked about again from 20% away', () => {
    expect(isRateJump(null, 5_000_000)).toBe(false);
    expect(isRateJump(500_000, 599_999)).toBe(false);
    expect(isRateJump(500_000, 600_000)).toBe(true);
    expect(isRateJump(500_000, 400_000)).toBe(true);
    expect(isRateJump(571_500, 5_715_000)).toBe(true);
  });

  it('is old after a day', () => {
    const now = Date.parse('2027-01-14T09:00:00Z');
    expect(isOldRate('2027-01-13T09:00:00Z', now)).toBe(false);
    expect(isOldRate('2027-01-13T08:59:59Z', now)).toBe(true);
    expect(isOldRate(null, now)).toBe(false);
  });
});
