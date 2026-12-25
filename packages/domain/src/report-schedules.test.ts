import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cadenceLabel,
  coveredDays,
  instantOf,
  nextRun,
  reportPermission,
  reportScheduleInputSchema,
} from './report-schedules';

const NY = 'America/New_York';
const daily = (minuteOfDay: number) => ({ cadence: 'daily' as const, weekday: null, minuteOfDay });

describe('when a schedule goes out', () => {
  it('uses the location clock, summer and winter', () => {
    const at = (iso: string) => nextRun(daily(23 * 60 + 30), NY, new Date(iso)).toISOString();
    expect(at('2026-12-21T12:00:00Z')).toBe('2026-12-22T04:30:00.000Z');
    expect(at('2026-07-01T12:00:00Z')).toBe('2026-07-02T03:30:00.000Z');
    // Exactly at the time: the next one is tomorrow.
    expect(at('2026-12-22T04:30:00Z')).toBe('2026-12-23T04:30:00.000Z');
  });

  it('weekly on its day, monthly on the 1st', () => {
    const after = new Date('2026-12-21T12:00:00Z'); // a Monday, 7 am in New York
    const weekly = { cadence: 'weekly' as const, weekday: 1, minuteOfDay: 7 * 60 };
    expect(nextRun(weekly, NY, after).toISOString()).toBe('2026-12-28T12:00:00.000Z');
    const monthly = { cadence: 'monthly' as const, weekday: null, minuteOfDay: 7 * 60 };
    expect(nextRun(monthly, NY, after).toISOString()).toBe('2027-01-01T12:00:00.000Z');
    expect(nextRun(monthly, NY, new Date('2027-01-01T12:00:00Z')).toISOString()).toBe(
      '2027-02-01T12:00:00.000Z',
    );
  });

  it('a skipped clock time goes an hour later, a doubled one the first time', () => {
    // 8 March 2026: 2:00 becomes 3:00. 1 November 2026: 1:30 comes twice.
    expect(instantOf('2026-03-08', 150, NY).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(instantOf('2026-11-01', 90, NY).toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('always moves forward, one day at a time for a daily one', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_439 }),
        fc.date({
          min: new Date('2026-01-01T00:00:00Z'),
          max: new Date('2027-12-31T00:00:00Z'),
          noInvalidDate: true,
        }),
        fc.constantFrom(NY, 'Europe/London', 'America/Los_Angeles', 'Pacific/Honolulu'),
        (minute, start, tz) => {
          const first = nextRun(daily(minute), tz, start);
          const second = nextRun(daily(minute), tz, first);
          expect(first > start).toBe(true);
          const hours = (second.getTime() - first.getTime()) / 3_600_000;
          expect(hours).toBeGreaterThanOrEqual(22);
          expect(hours).toBeLessThanOrEqual(26);
        },
      ),
    );
  });
});

describe('what it covers and who may get it', () => {
  it.each([
    ['today', '2026-12-01', '2026-12-01'],
    ['yesterday', '2026-11-30', '2026-11-30'],
    ['last-7-days', '2026-11-24', '2026-11-30'],
    ['month-to-date', '2026-12-01', '2026-12-01'],
    ['last-month', '2026-11-01', '2026-11-30'],
  ] as const)('%s sent on 1 December', (covers, from, to) => {
    expect(coveredDays(covers, '2026-12-01')).toEqual({ from, to });
  });

  it('names the cadence and the permission', () => {
    expect(cadenceLabel(daily(1_410))).toBe('Every day 11:30 pm');
    expect(cadenceLabel({ cadence: 'weekly', weekday: 1, minuteOfDay: 420 })).toBe(
      'Mondays 7:00 am',
    );
    expect(reportPermission('profit-loss')).toBe('finance:view');
    expect(reportPermission('waste')).toBe('inventory:view');
    expect(reportPermission('covers')).toBe('reports:read');
  });

  it('refuses a weekly one without a day and an inventory one without a location', () => {
    const base = {
      reportKey: 'sales-summary',
      locationId: null,
      cadence: 'daily',
      minuteOfDay: 0,
      covers: 'today',
      membershipIds: ['019b2a00-0001-7000-8000-000000000031'],
    };
    expect(reportScheduleInputSchema.safeParse(base).success).toBe(true);
    for (const bad of [
      { ...base, cadence: 'weekly' },
      { ...base, reportKey: 'waste' },
      { ...base, membershipIds: [] },
    ])
      expect(reportScheduleInputSchema.safeParse(bad).success).toBe(false);
  });
});
