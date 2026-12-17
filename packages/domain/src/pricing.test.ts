import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { splitVat, tradingDay } from './pricing';

describe('splitVat', () => {
  it('extracts 20% VAT from a gross price', () => {
    expect(splitVat(1200, 2000)).toEqual({ netMinor: 1000, vatMinor: 200 });
    expect(splitVat(650, 2000)).toEqual({ netMinor: 542, vatMinor: 108 });
  });
  it('handles zero rate and zero amount', () => {
    expect(splitVat(500, 0)).toEqual({ netMinor: 500, vatMinor: 0 });
    expect(splitVat(0, 2000)).toEqual({ netMinor: 0, vatMinor: 0 });
  });
  it('always adds back up to gross', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        (g, r) => {
          const { netMinor, vatMinor } = splitVat(g, r);
          expect(netMinor + vatMinor).toBe(g);
          expect(vatMinor).toBeGreaterThanOrEqual(0);
          expect(vatMinor).toBeLessThanOrEqual(g);
        },
      ),
    );
  });
});

describe('tradingDay', () => {
  it('keeps late-night trading on the previous day until the rollover hour', () => {
    // 2026-03-02 03:30 London (GMT) with rollover 4 -> still 1 March
    expect(tradingDay(new Date('2026-03-02T03:30:00Z'), 'Europe/London', 4)).toBe('2026-03-01');
    expect(tradingDay(new Date('2026-03-02T04:00:00Z'), 'Europe/London', 4)).toBe('2026-03-02');
  });
  it('uses the location time zone, including daylight saving', () => {
    // 2026-07-01 23:30 UTC is 00:30 on 2 July in London (BST); rollover 0 -> 2 July
    expect(tradingDay(new Date('2026-07-01T23:30:00Z'), 'Europe/London', 0)).toBe('2026-07-02');
    expect(tradingDay(new Date('2026-07-01T23:30:00Z'), 'America/New_York', 0)).toBe('2026-07-01');
  });
});
