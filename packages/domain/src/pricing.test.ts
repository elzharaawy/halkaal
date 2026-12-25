import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeTax, formatRate, percentToPpm, ppmToPercent, tradingDay } from './pricing';

describe('rates', () => {
  it('stores fractional percentages exactly', () => {
    expect(percentToPpm(8.875)).toBe(88_750);
    expect(percentToPpm(20)).toBe(200_000);
    expect(ppmToPercent(88_750)).toBe(8.875);
    expect(formatRate(88_750)).toBe('8.875%');
    expect(formatRate(0)).toBe('0%');
  });
});

describe('computeTax', () => {
  it('adds 8.875% sales tax on top of the price', () => {
    // $10.00 -> 88.75 cents -> 89
    expect(computeTax(1000, 88_750)).toEqual({ netMinor: 1000, taxMinor: 89, grossMinor: 1089 });
    // $18.00 -> 159.75 -> 160
    expect(computeTax(1800, 88_750)).toEqual({ netMinor: 1800, taxMinor: 160, grossMinor: 1960 });
  });
  it('rounds exact halves to even', () => {
    expect(computeTax(50, 50_000).taxMinor).toBe(2); // 2.5 -> 2
    expect(computeTax(70, 50_000).taxMinor).toBe(4); // 3.5 -> 4
  });
  it('handles a zero rate and a zero amount', () => {
    expect(computeTax(500, 0)).toEqual({ netMinor: 500, taxMinor: 0, grossMinor: 500 });
    expect(computeTax(0, 88_750)).toEqual({ netMinor: 0, taxMinor: 0, grossMinor: 0 });
  });
});

describe('computeTax invariants', () => {
  const amounts = fc.integer({ min: 0, max: 1_000_000_000 });
  const rates = fc.integer({ min: 0, max: 1_000_000 });
  it('net + tax = gross to the cent', () => {
    fc.assert(
      fc.property(amounts, rates, (a, r) => {
        const t = computeTax(a, r);
        expect(t.netMinor + t.taxMinor).toBe(t.grossMinor);
        expect(t.netMinor).toBe(a);
        expect(t.taxMinor).toBeGreaterThanOrEqual(0);
      }),
    );
  });
  it('is within half a cent of the exact tax', () => {
    fc.assert(
      fc.property(amounts, rates, (a, r) => {
        const added = computeTax(a, r).taxMinor;
        expect(Math.abs(added - (a * r) / 1_000_000)).toBeLessThanOrEqual(0.5 + 1e-6);
      }),
    );
  });
  it('rejects non-integers and negative rates', () => {
    expect(() => computeTax(1.5, 0)).toThrow(RangeError);
    expect(() => computeTax(100, -1)).toThrow(RangeError);
  });
});

describe('tradingDay', () => {
  it('keeps late-night trading on the previous day until the rollover hour', () => {
    expect(tradingDay(new Date('2026-03-02T03:30:00Z'), 'Europe/London', 4)).toBe('2026-03-01');
    expect(tradingDay(new Date('2026-03-02T04:00:00Z'), 'Europe/London', 4)).toBe('2026-03-02');
  });
  it('uses the location time zone, including daylight saving', () => {
    expect(tradingDay(new Date('2026-07-01T23:30:00Z'), 'Europe/London', 0)).toBe('2026-07-02');
    expect(tradingDay(new Date('2026-07-01T23:30:00Z'), 'America/New_York', 0)).toBe('2026-07-01');
  });
});
