import { describe, expect, it } from 'vitest';
import { addMonths, earnedTips, monthDays, monthLabel, weekStart, type TipRecord } from './bank';

const tip = (r: Partial<TipRecord>): TipRecord => ({
  orderId: 'o1',
  kind: 'payment',
  method: 'card',
  tipMinor: 300,
  membershipId: 'marco',
  day: '2026-12-21',
  ...r,
});
const owed = (rs: TipRecord[]) => {
  const out: Record<string, number> = {};
  for (const e of earnedTips(rs)) out[e.membershipId] = (out[e.membershipId] ?? 0) + e.amountMinor;
  return out;
};

describe('earnedTips', () => {
  it('gives a tip to who took the payment, and takes a refund back from them', () => {
    expect(
      owed([
        tip({}),
        tip({ membershipId: 'giulia', tipMinor: 100 }),
        tip({ orderId: 'o2', membershipId: 'giulia', tipMinor: 250 }),
        tip({ kind: 'refund', membershipId: 'manager', tipMinor: 400 }),
      ]),
    ).toEqual({ marco: 0, giulia: 250 });
  });

  it('shares a part refund to the cent', () => {
    const o = owed([
      tip({ tipMinor: 100 }),
      tip({ membershipId: 'giulia', tipMinor: 100 }),
      tip({ kind: 'refund', membershipId: 'manager', tipMinor: 101 }),
    ]);
    expect(o.marco! + o.giulia!).toBe(99);
    expect(o.manager).toBeUndefined();
  });
});

describe('months and weeks', () => {
  it('names, bounds and moves months', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(monthDays('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
  });
  it.each([
    ['2026-12-21', '2026-12-21'],
    ['2026-12-27', '2026-12-21'],
    ['2027-01-01', '2026-12-28'],
  ])('the week of %s starts %s', (d, monday) => expect(weekStart(d)).toBe(monday));
});
