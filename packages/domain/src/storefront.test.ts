import { describe, expect, it } from 'vitest';
import {
  minuteLabel,
  openingPeriodSchema,
  overlappingPeriods,
  parsePeriod,
  periodLabel,
  slugSchema,
} from './storefront';

const p = (weekday: number, opensMinute: number, closesMinute: number) => ({
  weekday,
  opensMinute,
  closesMinute,
});

describe('opening periods', () => {
  it('reads typed times, a closing time before the opening time being after midnight', () => {
    expect(parsePeriod('11:30', '15:00')).toEqual({ opensMinute: 690, closesMinute: 900 });
    expect(parsePeriod('18:00', '02:00')).toEqual({ opensMinute: 1080, closesMinute: 1560 });
    expect(parsePeriod('17:00', '24:00')).toEqual({ opensMinute: 1020, closesMinute: 1440 });
    expect(parsePeriod('00:00', '00:00')).toEqual({ opensMinute: 0, closesMinute: 1440 });
    expect(parsePeriod('24:00', '02:00')).toBeNull();
    expect(parsePeriod('noon', '15:00')).toBeNull();
    expect(parsePeriod('11:30', '25:00')).toBeNull();
  });

  it('labels periods past midnight with the next day clock', () => {
    expect(periodLabel(p(5, 1080, 1560))).toBe('18:00 – 02:00');
    expect(periodLabel(p(5, 1020, 1440))).toBe('17:00 – 24:00');
    expect(minuteLabel(690)).toBe('11:30');
  });

  it('accepts periods of up to 24 hours, past midnight too', () => {
    expect(openingPeriodSchema.safeParse(p(5, 1080, 1560)).success).toBe(true);
    expect(openingPeriodSchema.safeParse(p(5, 0, 1440)).success).toBe(true);
    expect(openingPeriodSchema.safeParse(p(5, 600, 2100)).success).toBe(false);
    expect(openingPeriodSchema.safeParse(p(5, 900, 900)).success).toBe(false);
    expect(openingPeriodSchema.safeParse(p(5, 1440, 1500)).success).toBe(false);
  });

  it('finds overlaps on one day, past midnight into the next day, and Saturday night into Sunday', () => {
    // Lunch and dinner on Monday, a late Friday: fine, also when one closes as the next opens.
    expect(
      overlappingPeriods([p(1, 690, 900), p(1, 1020, 1320), p(5, 1080, 1560), p(1, 900, 960)]),
    ).toBeNull();
    expect(overlappingPeriods([p(1, 690, 900), p(1, 840, 1200)])).toEqual([
      p(1, 690, 900),
      p(1, 840, 1200),
    ]);
    // Friday until 02:00 against Saturday from 01:00.
    expect(overlappingPeriods([p(6, 60, 600), p(5, 1080, 1560)])).toEqual([
      p(5, 1080, 1560),
      p(6, 60, 600),
    ]);
    // Saturday until 03:00 against Sunday from 02:00 (the week wraps).
    expect(overlappingPeriods([p(0, 120, 600), p(6, 1200, 1620)])).toEqual([
      p(6, 1200, 1620),
      p(0, 120, 600),
    ]);
    expect(overlappingPeriods([p(0, 180, 600), p(6, 1200, 1620)])).toBeNull();
  });
});

describe('storefront address', () => {
  it('takes lower-case letters, digits and single hyphens, not reserved words', () => {
    expect(slugSchema.parse(' Nonnas-Camden ')).toBe('nonnas-camden');
    for (const bad of ['admin', 'ab', 'a--b', '-ab', 'über'])
      expect(slugSchema.safeParse(bad).success, bad).toBe(false);
  });
});
