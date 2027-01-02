import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  changeDue,
  quickTenders,
  settledLine,
  splitBill,
  splitBySeat,
  splitEvenly,
  tipForPercent,
  unpaidMark,
} from './payments';
import { countTotal } from './shifts';
import { computeTax } from './pricing';

const line = (id: string, net: number, seat: number | null, status = 'sent' as const) => {
  const t = computeTax(net, 88_750);
  return { id, name: id, quantity: 1, netMinor: t.netMinor, taxMinor: t.taxMinor, seat, status };
};

const lineArb = fc.record({
  net: fc.integer({ min: 0, max: 200_000 }),
  seat: fc.option(fc.integer({ min: 1, max: 8 }), { nil: null }),
  rate: fc.constantFrom(0, 60_000, 88_750, 100_000),
  void: fc.boolean(),
});

describe('splitBill', () => {
  it('parts always add up to the bill, net and tax each to the cent', () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { maxLength: 20 }),
        fc.integer({ min: 1, max: 10 }),
        (raw, covers) => {
          const lines = raw.map((r, i) => {
            const t = computeTax(r.net, r.rate);
            return {
              id: `l${i}`,
              name: `Item ${i}`,
              quantity: 1,
              netMinor: t.netMinor,
              taxMinor: t.taxMinor,
              seat: r.seat,
              status: r.void ? ('void' as const) : ('sent' as const),
            };
          });
          const live = lines.filter((l) => l.status !== 'void');
          const parts = splitBySeat(lines, covers);
          expect(parts.reduce((s, p) => s + p.netMinor, 0)).toBe(
            live.reduce((s, l) => s + l.netMinor, 0),
          );
          expect(parts.reduce((s, p) => s + p.taxMinor, 0)).toBe(
            live.reduce((s, l) => s + l.taxMinor, 0),
          );
          for (const p of parts) expect(p.totalMinor).toBe(p.netMinor + p.taxMinor);
        },
      ),
    );
  });

  it('puts seated lines on their seat and shares the rest', () => {
    const parts = splitBySeat(
      [
        line('pizza', 1250, 1),
        line('pasta', 1650, 2),
        line('burrata', 1150, null),
        line('x', 999, 2, 'void' as never),
      ],
      2,
    );
    expect(parts.map((p) => p.label)).toEqual(['Seat 1', 'Seat 2']);
    expect(parts[0]!.items.map((i) => [i.name, i.sharedBy, i.netMinor])).toEqual([
      ['pizza', 1, 1250],
      ['burrata', 2, 575],
    ]);
    expect(parts[1]!.items.map((i) => i.name)).toEqual(['pasta', 'burrata']);
  });

  it('assigns by item; unassigned items are shared', () => {
    const lines = [line('a', 1000, null), line('b', 2000, null), line('c', 301, null)];
    const parts = splitBill(
      lines,
      [
        { key: 'g1', label: 'Guest 1' },
        { key: 'g2', label: 'Guest 2' },
      ],
      (l) => ({ a: 'g1', b: 'g2' })[l.id as 'a' | 'b'] ?? null,
    );
    expect(parts[0]!.netMinor + parts[1]!.netMinor).toBe(3301);
    expect(parts[0]!.items.find((i) => i.lineId === 'c')!.netMinor).toBe(151);
    expect(parts[1]!.items.find((i) => i.lineId === 'c')!.netMinor).toBe(150);
  });
});

describe('splitEvenly', () => {
  it('never loses a penny', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 1, max: 20 }),
        (amount, ways) => {
          const parts = splitEvenly(amount, ways);
          expect(parts).toHaveLength(ways);
          expect(parts.reduce((s, p) => s + p.totalMinor, 0)).toBe(amount);
          const amounts = parts.map((p) => p.totalMinor);
          expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(1);
        },
      ),
    );
    expect(splitEvenly(11073, 3).map((p) => [p.label, p.totalMinor])).toEqual([
      ['1 of 3', 3691],
      ['2 of 3', 3691],
      ['3 of 3', 3691],
    ]);
  });
});

describe('cash', () => {
  it('works out change and quick notes', () => {
    expect(changeDue(5000, 3457)).toBe(1543);
    expect(changeDue(2000, 3457)).toBe(0);
    expect(quickTenders(3457)).toEqual([4000, 5000]);
    expect(quickTenders(4000)).toEqual([5000, 10_000]);
    expect(quickTenders(899)).toEqual([1000, 2000]);
  });
});

describe('tips', () => {
  it('works out percentage tips to the cent', () => {
    expect(tipForPercent(3457, 18)).toBe(622);
    expect(tipForPercent(1000, 15)).toBe(150);
    expect(tipForPercent(2500, 20)).toBe(500);
    expect(tipForPercent(0, 20)).toBe(0);
  });
});

describe('drawer count', () => {
  it('adds up notes and coins', () => {
    expect(countTotal({ '10000': 1, '5000': 2, '2000': 9, '25': 14, '1': 40 })).toBe(38_390);
    expect(countTotal({})).toBe(0);
  });
});

describe('what a closed bill says under its total', () => {
  const pay = (method: string, amountMinor: number, kind = 'payment') =>
    ({ kind, method, amountMinor }) as never;
  it('never calls money that is still owed paid', () => {
    expect(settledLine({ payments: [pay('card', 500)], paidMinor: 500 })).toEqual({
      label: 'Paid in full',
      amountMinor: 500,
    });
    expect(
      settledLine({ payments: [pay('cash', 200), pay('account', 300)], paidMinor: 500 }),
    ).toEqual({ label: 'To pay later', amountMinor: 300 });
  });
});

describe('a bill printed before payment', () => {
  const open = { closedAt: null, paidMinor: 0, balanceMinor: 1100 };

  it('is marked while something is owed, and says when a part was paid', () => {
    expect(unpaidMark(open)).toBe('NOT PAID');
    expect(unpaidMark({ ...open, paidMinor: 100, balanceMinor: 1000 })).toBe('NOT PAID IN FULL');
  });

  it('is an ordinary receipt once it is closed or nothing is owed', () => {
    expect(unpaidMark({ closedAt: '2026-03-01T12:00:00Z', paidMinor: 1100, balanceMinor: 0 })).toBe(
      null,
    );
    expect(unpaidMark({ ...open, balanceMinor: 0 })).toBe(null);
  });
});
