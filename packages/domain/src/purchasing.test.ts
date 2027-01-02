import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isPriceJump, lineTotalMinor, priceChangePpm, spreadExtra } from './purchasing';

describe('purchasing maths', () => {
  it('prices a line in whole cents, half-even', () => {
    expect(lineTotalMinor(980, 20_000)).toBe(19_600);
    expect(lineTotalMinor(415, 24_000)).toBe(9_960);
    expect(lineTotalMinor(1, 500)).toBe(0); // 0.5 cent -> even
    expect(lineTotalMinor(1, 1_500)).toBe(2); // 1.5 -> 2
    expect(lineTotalMinor(333, 2_500)).toBe(832); // 832.5 -> 832 (half-even)
  });

  it('flags price jumps from 5%', () => {
    expect(priceChangePpm(980, 1060)).toBe(81_633);
    expect(isPriceJump(priceChangePpm(980, 1060))).toBe(true);
    expect(isPriceJump(priceChangePpm(1000, 1049))).toBe(false);
    expect(isPriceJump(priceChangePpm(1000, 940))).toBe(true);
    expect(priceChangePpm(null, 500)).toBeNull();
  });

  it('spreads tax and delivery without losing a cent', () => {
    expect(spreadExtra([19_600, 9_960, 11_800], 1_420).reduce((a, b) => a + b, 0)).toBe(1_420);
    expect(spreadExtra([0, 0], 5)).toEqual([5, 0]);
    expect(spreadExtra([100, 200], 0)).toEqual([0, 0]);
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 0, max: 100_000 }),
        (lines, extra) => {
          const shares = spreadExtra(lines, extra);
          expect(shares.reduce((a, b) => a + b, 0)).toBe(extra);
          expect(shares.every((s) => s >= 0)).toBe(true);
        },
      ),
    );
  });
});
