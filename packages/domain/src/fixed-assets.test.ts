import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assetInputSchema,
  assetPreview,
  dueLosses,
  heldOn,
  lossDay,
  lossMonth,
  monthLoss,
  toSpread,
  type AssetPlan,
} from './fixed-assets';

const machine: AssetPlan = {
  costMinor: 600_000,
  endValueMinor: 50_000,
  lostBeforeMinor: 0,
  months: 60,
  firstMonth: '2026-12',
};

describe('straight line', () => {
  it('works the plan’s example out: 59 times $91.66 and $92.06 at the end', () => {
    expect(monthLoss(machine, 1)).toBe(9_166);
    expect(monthLoss(machine, 59)).toBe(9_166);
    expect(monthLoss(machine, 60)).toBe(9_206);
    expect([monthLoss(machine, 0), monthLoss(machine, 61)]).toEqual([0, 0]);
    expect(lossMonth(machine, 60)).toBe('2031-11');
  });

  it('always ends at the value at the end, never goes up, and all months but the last are equal', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000_000 }),
        fc.nat(1_000_000),
        fc.nat(1_000_000),
        fc.integer({ min: 1, max: 600 }),
        (spread, endValueMinor, lostBeforeMinor, months) => {
          const p = {
            costMinor: spread + endValueMinor + lostBeforeMinor,
            endValueMinor,
            lostBeforeMinor,
            months,
          };
          expect(toSpread(p)).toBe(spread);
          const all = Array.from({ length: months }, (_, i) => monthLoss(p, i + 1));
          expect(all.reduce((n, x) => n + x, 0)).toBe(spread);
          expect(Math.min(...all)).toBeGreaterThanOrEqual(0);
          expect(new Set(all.slice(0, -1)).size).toBeLessThanOrEqual(1);
          expect(all[months - 1]).toBeGreaterThanOrEqual(all[0]!);
          expect(all[months - 1]! - all[0]!).toBeLessThan(months);
        },
      ),
    );
  });

  it('nothing for something that keeps its value', () => {
    const land = { ...machine, months: 0 };
    expect([toSpread(land), monthLoss(land, 1)]).toEqual([0, 0]);
    expect(dueLosses(land, 0, '2030-01-01')).toEqual([]);
  });
});

describe('the months that are due', () => {
  it('each on its last day, missed ones too, and none twice', () => {
    expect(dueLosses(machine, 0, '2026-12-30')).toEqual([]);
    expect(dueLosses(machine, 0, '2026-12-31')).toEqual([{ month: '2026-12', amountMinor: 9_166 }]);
    expect(dueLosses(machine, 1, '2027-02-28').map((d) => d.month)).toEqual(['2027-01', '2027-02']);
    expect(dueLosses(machine, 3, '2027-03-10')).toEqual([]);
    expect(dueLosses(machine, 59, '2040-01-01')).toEqual([
      { month: '2031-11', amountMinor: 9_206 },
    ]);
    expect(dueLosses(machine, 60, '2040-01-01')).toEqual([]);
  });
  it('and none in the month it is sold', () => {
    expect(dueLosses(machine, 0, '2027-03-31', '2027-02').map((d) => d.month)).toEqual([
      '2026-12',
      '2027-01',
    ]);
  });
  it('made up later never before the asset was back in the register', () => {
    expect(lossDay('2027-03', '2026-12-03')).toBe('2027-03-31');
    expect(lossDay('2027-03', '2027-05-05')).toBe('2027-05-05');
  });
});

it('adds up what the register held on a day', () => {
  const events = [
    { day: '2026-12-03', costMinor: 600_000, lostMinor: 0 },
    { day: '2026-12-31', costMinor: 0, lostMinor: 9_166 },
    { day: '2027-01-10', costMinor: -600_000, lostMinor: -9_166 },
  ];
  expect(heldOn(events, '2026-12-02')).toEqual({ costMinor: 0, lostMinor: 0 });
  expect(heldOn(events, '2026-12-31')).toEqual({ costMinor: 600_000, lostMinor: 9_166 });
  expect(heldOn(events, '2027-01-10')).toEqual({ costMinor: 0, lostMinor: 0 });
});

describe('adding one', () => {
  const id = '019b2a00-0000-7000-8000-000000000001';
  const input = (more: object = {}) =>
    assetInputSchema.safeParse({
      id,
      locationId: id,
      name: 'Oven',
      kind: 'equipment',
      how: 'bank',
      entryDate: '2026-10-06',
      costMinor: 400_000,
      months: 40,
      firstMonth: '2026-10',
      ...more,
    });
  const problem = (more: object) =>
    input(more).error?.issues.map((i) => i.path.join('.')) ?? ['none'];
  it('asks for what each way needs, and only for that', () => {
    expect(input().success).toBe(true);
    expect(problem({ how: 'booked' })).toEqual(['lineId']);
    expect(problem({ how: 'booked', lineId: id, entryDate: null })).toEqual(['none']);
    expect(problem({ how: 'expense', lineId: id, entryDate: null })).toEqual(['entryDate']);
    expect(problem({ lineId: id })).toEqual(['lineId']);
    expect(problem({ lostBeforeMinor: 100 })).toEqual(['lostBeforeMinor']);
    expect(problem({ endValueMinor: 400_000 })).toEqual(['endValueMinor']);
    expect(problem({ endValueMinor: 400_000, months: 0 })).toEqual(['none']);
    expect(problem({ how: 'owned', lostBeforeMinor: 400_001 })).toContain('lostBeforeMinor');
    expect(problem({ costMinor: 0, months: 0 })).toEqual(['costMinor']);
    expect(problem({ firstMonth: '2026-13' })).toEqual(['firstMonth']);
  });

  it('shows what it will post: the plan’s oven', () => {
    const names = { cost: 'C', lost: 'L', expense: 'E', bank: 'B', equity: 'Q', from: 'F' };
    const oven = {
      costMinor: 400_000,
      endValueMinor: 0,
      lostBeforeMinor: 0,
      months: 40,
      firstMonth: '2026-10',
      day: '2026-10-06',
      today: '2026-12-31',
    };
    const shown = assetPreview({ ...oven, how: 'expense' }, names);
    expect(shown.lines.map((l) => [l.day, l.debit, l.credit, l.amountMinor])).toEqual([
      ['2026-10-06', 'C', 'F', 400_000],
      ['2026-10-31', 'E', 'L', 10_000],
      ['2026-11-30', 'E', 'L', 10_000],
      ['2026-12-31', 'E', 'L', 10_000],
    ]);
    expect(shown.then).toBe('Then $100.00 each month on its last day, until January 2030');
    expect(assetPreview({ ...oven, how: 'booked' }, names).lines).toHaveLength(3);
    expect(
      assetPreview(
        { ...oven, how: 'owned', lostBeforeMinor: 150_000, firstMonth: '2027-01' },
        names,
      ).lines.map((l) => [l.credit, l.amountMinor]),
    ).toEqual([
      ['L', 150_000],
      ['Q', 250_000],
    ]);
  });
});
