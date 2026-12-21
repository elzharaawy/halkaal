import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, menuEngineering, previousPeriod } from './report-schemas';

describe('report dates', () => {
  it('lists days, moves them and finds the previous period', () => {
    expect(daysBetween('2026-02-27', '2026-03-02')).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(previousPeriod('2026-12-01', '2026-12-21')).toEqual({
      from: '2026-11-10',
      to: '2026-11-30',
    });
  });
});

describe('menuEngineering', () => {
  it('classes items by popularity (70% of an even share) and margin (weighted average)', () => {
    // 4 costed items, 100 units: an even share is 25, popular from 17.5 units; average margin
    // (40×500 + 30×200 + 10×600 + 20×100) / 100 = 340
    const classes = menuEngineering([
      { units: 40, marginEachMinor: 500 }, // popular, high margin
      { units: 30, marginEachMinor: 200 }, // popular, low
      { units: 10, marginEachMinor: 600 }, // not popular, high
      { units: 20, marginEachMinor: 100 }, // popular (20 >= 17.5), low
      { units: 50, marginEachMinor: null }, // no recipe: left out of both averages
    ]);
    expect(classes).toEqual(['star', 'plowhorse', 'puzzle', 'plowhorse', 'no_recipe']);
    expect(
      menuEngineering([
        { units: 90, marginEachMinor: 300 },
        { units: 10, marginEachMinor: 100 },
      ]),
    ).toEqual(['star', 'dog']);
  });

  it('copes with nothing costed or nothing sold', () => {
    expect(menuEngineering([])).toEqual([]);
    expect(menuEngineering([{ units: 3, marginEachMinor: null }])).toEqual(['no_recipe']);
    expect(menuEngineering([{ units: 0, marginEachMinor: 100 }])).toEqual(['dog']);
  });
});
