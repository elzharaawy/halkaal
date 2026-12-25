import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { grossEstimate, roundEntry, roundTime, splitOvertime, workweekOf } from './pay';

const H = 3600;

describe('splitOvertime (weekly40)', () => {
  it('pays time past 40 hours in a workweek as overtime, in clock-in order', () => {
    // Monday-start weeks; five 9-hour days from Mon 15 Dec, then a shift in the next week.
    const days = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'];
    const entries = days.map((d, i) => ({
      id: `e${i}`,
      tradingDay: d,
      clockedInAt: `${d}T14:00:00Z`,
      workedSeconds: 9 * H,
    }));
    entries.push({
      id: 'next',
      tradingDay: '2026-12-22',
      clockedInAt: '2026-12-22T14:00:00Z',
      workedSeconds: 8 * H,
    });
    const split = splitOvertime(entries, 'weekly40', 1);
    expect(split.get('e3')).toEqual({
      regularSeconds: 9 * H,
      overtimeSeconds: 0,
      doubleTimeSeconds: 0,
    });
    expect(split.get('e4')).toEqual({
      regularSeconds: 4 * H,
      overtimeSeconds: 5 * H,
      doubleTimeSeconds: 0,
    });
    expect(split.get('next')).toEqual({
      regularSeconds: 8 * H,
      overtimeSeconds: 0,
      doubleTimeSeconds: 0,
    });
  });

  it('starts the week on the day the location says', () => {
    expect(workweekOf('2026-12-21', 1)).toBe('2026-12-21'); // a Monday
    expect(workweekOf('2026-12-20', 1)).toBe('2026-12-14'); // Sunday belongs to the week before
    expect(workweekOf('2026-12-20', 0)).toBe('2026-12-20');
  });

  it('never loses a second: each entry splits into its time worked, and a week has at most 40 regular hours', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            day: fc.integer({ min: 0, max: 20 }),
            worked: fc.integer({ min: 0, max: 16 * H }),
          }),
          {
            maxLength: 30,
          },
        ),
        fc.integer({ min: 0, max: 6 }),
        (rows, start) => {
          const entries = rows.map((r, i) => {
            const d = new Date(Date.UTC(2026, 11, 1 + r.day)).toISOString().slice(0, 10);
            return {
              id: `e${i}`,
              tradingDay: d,
              clockedInAt: `${d}T${String(i % 24).padStart(2, '0')}:00:00Z`,
              workedSeconds: r.worked,
            };
          });
          const split = splitOvertime(entries, 'weekly40', start);
          const regularByWeek = new Map<string, number>();
          for (const e of entries) {
            const s = split.get(e.id)!;
            expect(s.regularSeconds + s.overtimeSeconds + s.doubleTimeSeconds).toBe(
              e.workedSeconds,
            );
            const w = workweekOf(e.tradingDay, start);
            regularByWeek.set(w, (regularByWeek.get(w) ?? 0) + s.regularSeconds);
          }
          for (const total of regularByWeek.values()) expect(total).toBeLessThanOrEqual(40 * H);
        },
      ),
    );
  });
});

describe('grossEstimate', () => {
  it('pays overtime at 1.5×, rounded half to even once', () => {
    expect(
      grossEstimate({ regularSeconds: 8 * H, overtimeSeconds: 0, doubleTimeSeconds: 0 }, 1250),
    ).toBe(10_000);
    expect(
      grossEstimate({ regularSeconds: 0, overtimeSeconds: 2 * H, doubleTimeSeconds: 0 }, 1250),
    ).toBe(3_750);
    // 1 minute at $12.50 = 20.8333 cents.
    expect(
      grossEstimate({ regularSeconds: 60, overtimeSeconds: 0, doubleTimeSeconds: 0 }, 1250),
    ).toBe(21);
    // 36 s at $12.50 = 12.5 cents: half to even gives 12.
    expect(
      grossEstimate({ regularSeconds: 36, overtimeSeconds: 0, doubleTimeSeconds: 0 }, 1250),
    ).toBe(12);
  });
});

describe('rounding', () => {
  it('rounds clock times to the nearest step, both ways', () => {
    expect(roundTime('2026-12-22T09:07:29Z', 15)).toBe('2026-12-22T09:00:00.000Z');
    expect(roundTime('2026-12-22T09:07:30Z', 15)).toBe('2026-12-22T09:15:00.000Z');
    expect(roundTime('2026-12-22T09:07:30Z', 0)).toBe('2026-12-22T09:07:30Z');
    expect(
      roundEntry(
        { clockedInAt: '2026-12-22T09:02:00Z', clockedOutAt: '2026-12-22T17:04:00Z', breaks: [] },
        5,
      ),
    ).toMatchObject({
      clockedInAt: '2026-12-22T09:00:00.000Z',
      clockedOutAt: '2026-12-22T17:05:00.000Z',
    });
  });
});
