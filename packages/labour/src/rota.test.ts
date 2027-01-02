import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { labourPpm, plannedSeconds, rotaCost, type PlannedShift } from './rota';

const shift = (over: Partial<PlannedShift> & { id: string }): PlannedShift => ({
  membershipId: 'marco',
  tradingDay: '2026-12-21',
  startsAt: '2026-12-21T16:00:00.000Z',
  endsAt: '2026-12-22T00:00:00.000Z',
  breakMinutes: 0,
  rateMinor: 2_000,
  ...over,
});

const day = (n: number) => `2026-12-${String(21 + n).padStart(2, '0')}`;

describe('rotaCost', () => {
  it('takes unpaid breaks off and prices each shift at its rate', () => {
    expect(plannedSeconds(shift({ id: 'a', breakMinutes: 30 }))).toBe(7.5 * 3600);
    const cost = rotaCost(
      [
        shift({ id: 'a', breakMinutes: 30 }),
        shift({ id: 'b', membershipId: 'giulia', rateMinor: 1_850 }),
      ],
      'weekly40',
      1,
    );
    expect(cost.plannedSeconds).toBe(15.5 * 3600);
    expect(cost.costMinor).toBe(15_000 + 14_800);
    expect(cost.unpriced).toBe(0);
  });

  it('plans overtime past 40 hours a person, from the day it starts', () => {
    // Six 8-hour shifts Monday to Saturday: 48 h, the last 8 at time and a half.
    const shifts = [0, 1, 2, 3, 4, 5].map((n) =>
      shift({
        id: `s${n}`,
        tradingDay: day(n),
        startsAt: `${day(n)}T14:00:00.000Z`,
        endsAt: `${day(n)}T22:00:00.000Z`,
      }),
    );
    const cost = rotaCost(shifts, 'weekly40', 1);
    expect(cost.overtimeSeconds).toBe(8 * 3600);
    expect(cost.people.get('marco')).toEqual({ plannedSeconds: 48 * 3600, overtimeFrom: day(5) });
    expect(cost.costMinor).toBe(40 * 2_000 + 8 * 3_000);
  });

  it('never counts open shifts towards overtime, and leaves shifts without a rate out of the cost', () => {
    const cost = rotaCost(
      [
        shift({ id: 'open', membershipId: null, rateMinor: 1_600 }),
        shift({ id: 'norate', rateMinor: null }),
      ],
      'weekly40',
      1,
    );
    expect(cost.costMinor).toBe(8 * 1_600);
    expect(cost.unpriced).toBe(1);
    expect(cost.people.has('open')).toBe(false);
  });

  it('adds up: cost of the week = cost of its shifts, hours = regular + overtime', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            who: fc.constantFrom('a', 'b', null),
            d: fc.integer({ min: 0, max: 6 }),
            start: fc.integer({ min: 0, max: 14 }),
            hours: fc.integer({ min: 1, max: 12 }),
            br: fc.constantFrom(0, 15, 30),
            rate: fc.option(fc.integer({ min: 0, max: 5_000 })),
          }),
          { maxLength: 20 },
        ),
        (rows) => {
          const shifts = rows.map((r, i) =>
            shift({
              id: `x${i}`,
              membershipId: r.who,
              tradingDay: day(r.d),
              startsAt: new Date(
                Date.parse(`${day(r.d)}T00:00:00Z`) + r.start * 3_600_000,
              ).toISOString(),
              endsAt: new Date(
                Date.parse(`${day(r.d)}T00:00:00Z`) + (r.start + r.hours) * 3_600_000,
              ).toISOString(),
              breakMinutes: r.br,
              rateMinor: r.rate,
            }),
          );
          const cost = rotaCost(shifts, 'weekly40', 1);
          const parts = [...cost.shifts.values()];
          expect(parts.reduce((n, p) => n + (p.costMinor ?? 0), 0)).toBe(cost.costMinor);
          expect(parts.reduce((n, p) => n + p.plannedSeconds, 0)).toBe(cost.plannedSeconds);
          for (const [, p] of cost.people)
            expect(p.overtimeFrom !== null).toBe(p.plannedSeconds > 40 * 3600);
        },
      ),
    );
  });

  it('gives labour as a share of sales', () => {
    expect(labourPpm(9_840_00, 34_200_00)).toBe(287_719);
    expect(labourPpm(100, null)).toBeNull();
    expect(labourPpm(100, 0)).toBeNull();
  });
});
