import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { daysBetween, leaveBalance, leaveSecondsIn, type LeaveRule } from './leave';

const H = 3600;
const pto: LeaveRule = {
  accrualPpm: 33_333,
  yearlyGrantSeconds: 0,
  capSeconds: 80 * H,
  carryOverSeconds: 40 * H,
};

describe('leaveBalance', () => {
  it('accrues on hours worked, exactly over the year however the time is split', () => {
    const one = leaveBalance(
      pto,
      [{ day: '2026-03-01', kind: 'worked', seconds: 30 * H }],
      '2026-12-31',
    );
    const split = leaveBalance(
      pto,
      [
        { day: '2026-03-01', kind: 'worked', seconds: 10 * H },
        { day: '2026-03-02', kind: 'worked', seconds: 10 * H },
        { day: '2026-03-03', kind: 'worked', seconds: 10 * H },
      ],
      '2026-12-31',
    );
    // 30 h at 33 333 ppm = 3 599.96 s, rounded down once.
    expect(one.availableSeconds).toBe(3_599);
    expect(split.availableSeconds).toBe(one.availableSeconds);
  });

  it('takes leave off, stops at the cap and carries over at most the limit', () => {
    const rule: LeaveRule = { ...pto, accrualPpm: 0, yearlyGrantSeconds: 60 * H };
    const b = leaveBalance(
      rule,
      [
        { day: '2025-06-01', kind: 'taken', seconds: 8 * H },
        { day: '2026-02-01', kind: 'adjusted', seconds: 4 * H },
        { day: '2026-03-01', kind: 'taken', seconds: 16 * H },
      ],
      '2026-04-01',
    );
    // 2025: 60 - 8 = 52, 40 carried; 2026: grant capped at 80 (+40), +4, -16.
    expect(b).toEqual({
      carriedSeconds: 40 * H,
      earnedSeconds: 40 * H,
      adjustedSeconds: 4 * H,
      takenSeconds: 16 * H,
      availableSeconds: 68 * H,
    });
  });

  it('counts leave booked for later, and not work after the day asked about', () => {
    const b = leaveBalance(
      { ...pto, yearlyGrantSeconds: 40 * H },
      [
        { day: '2026-12-29', kind: 'taken', seconds: 24 * H },
        { day: '2027-01-04', kind: 'taken', seconds: 8 * H },
        { day: '2026-12-30', kind: 'worked', seconds: 300 * H },
      ],
      '2026-12-22',
    );
    expect(b.availableSeconds).toBe(8 * H);
  });

  it('never goes over the cap through accrual (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 20 * H }), { maxLength: 60 }),
        fc.integer({ min: 0, max: 200 * H }),
        (shifts, cap) => {
          const b = leaveBalance(
            { ...pto, capSeconds: cap },
            shifts.map((s, i) => ({
              day: `2026-0${1 + (i % 9)}-1${i % 10}`,
              kind: 'worked' as const,
              seconds: s,
            })),
            '2026-12-31',
          );
          return b.availableSeconds >= 0 && b.availableSeconds <= cap;
        },
      ),
    );
  });
});

describe('leaveSecondsIn', () => {
  it('spreads a request over its days so parts add up to it', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 200 * H }),
        fc.integer({ min: 0, max: 25 }),
        (n, seconds, cut) => {
          const startsOn = '2026-12-10';
          const days = daysBetween(startsOn, '2026-12-31').slice(0, n);
          const r = { startsOn, endsOn: days.at(-1)!, seconds };
          const split = daysBetween('2026-12-01', '2027-01-31')[cut + 9]!;
          const before = leaveSecondsIn(r, '2026-12-01', split);
          const after = leaveSecondsIn(
            r,
            new Date(Date.parse(`${split}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10),
            '2027-01-31',
          );
          return before + after === seconds;
        },
      ),
    );
    expect(
      leaveSecondsIn(
        { startsOn: '2026-12-29', endsOn: '2026-12-31', seconds: 10 },
        '2026-12-30',
        '2026-12-31',
      ),
    ).toBe(6);
  });
});
