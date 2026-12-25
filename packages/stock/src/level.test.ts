import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { StockError } from './errors';
import {
  EMPTY_LEVEL,
  adjustBy,
  adjustTo,
  giveBack,
  averageCostMinor,
  issue,
  receive,
  setTo,
  settleShortfall,
  type StockLevel,
} from './level';

describe('setTo (the first count)', () => {
  it('ends at what was counted, whatever was there, with the difference as the movement', () => {
    fc.assert(
      fc.property(
        fc.record({
          qtyMilli: fc.integer({ min: -1_000_000, max: 1_000_000_000 }),
          valueMinor: fc.nat(10_000_000),
        }),
        fc.record({ qtyMilli: fc.nat(1_000_000_000), valueMinor: fc.nat(10_000_000) }),
        (before, counted) => {
          const { level, movement } = setTo(before, counted);
          expect(level).toEqual(counted);
          expect(before.qtyMilli + movement.qtyMilli).toBe(counted.qtyMilli);
          expect(before.valueMinor + movement.valueMinor).toBe(counted.valueMinor);
        },
      ),
    );
  });
  it('refuses a negative count, a negative value and fractions', () => {
    for (const bad of [
      { qtyMilli: -1, valueMinor: 0 },
      { qtyMilli: 1.5, valueMinor: 0 },
      { qtyMilli: 1, valueMinor: -1 },
    ])
      expect(() => setTo(EMPTY_LEVEL, bad)).toThrow(StockError);
  });
});

describe('receive', () => {
  it('adds quantity and total value', () => {
    const a = receive(EMPTY_LEVEL, { qtyMilli: 10_000, valueMinor: 980 });
    expect(a.level).toEqual({ qtyMilli: 10_000, valueMinor: 980 });
    const b = receive(a.level, { qtyMilli: 5_000, valueMinor: 550 });
    expect(b.level).toEqual({ qtyMilli: 15_000, valueMinor: 1_530 });
    expect(b.movement).toEqual({ qtyMilli: 5_000, valueMinor: 550 });
    expect(averageCostMinor(b.level)).toBeCloseTo(102, 5); // 1530 cents / 15 units
  });
  it('refuses nothing, negative value and fractions', () => {
    for (const bad of [
      { qtyMilli: 0, valueMinor: 0 },
      { qtyMilli: -1, valueMinor: 5 },
      { qtyMilli: 1.5, valueMinor: 5 },
      { qtyMilli: 5, valueMinor: -1 },
    ])
      expect(() => receive(EMPTY_LEVEL, bad)).toThrow(StockError);
  });
});

describe('issue', () => {
  it('takes its share of the value, half-even', () => {
    // 3 units worth 10 cents: one unit is 3.33 -> 3; the rest takes exactly 7
    const l: StockLevel = { qtyMilli: 3_000, valueMinor: 10 };
    const a = issue(l, 1_000);
    expect(a.movement).toEqual({ qtyMilli: -1_000, valueMinor: -3 });
    const b = issue(a.level, 2_000);
    expect(b.movement).toEqual({ qtyMilli: -2_000, valueMinor: -7 });
    expect(b.level).toEqual({ qtyMilli: 0, valueMinor: 0 });
    // 5 cents over 2 units: half a unit's worth = 1.25 -> 1; 5 over 2, one unit = 2.5 -> 2 (even)
    expect(issue({ qtyMilli: 2_000, valueMinor: 5 }, 1_000).movement.valueMinor).toBe(-2);
    expect(issue({ qtyMilli: 2_000, valueMinor: 7 }, 1_000).movement.valueMinor).toBe(-4);
  });
  it('issuing everything leaves nothing, whatever the rounding', () => {
    const l: StockLevel = { qtyMilli: 7_000, valueMinor: 1_001 };
    expect(issue(l, 7_000).level).toEqual({ qtyMilli: 0, valueMinor: 0 });
  });
  it('lets stock go negative with no value (a sale is never refused)', () => {
    const l: StockLevel = { qtyMilli: 1_000, valueMinor: 300 };
    const a = issue(l, 3_000);
    expect(a.level).toEqual({ qtyMilli: -2_000, valueMinor: 0 });
    expect(a.movement).toEqual({ qtyMilli: -3_000, valueMinor: -300 });
    const b = issue(a.level, 500);
    expect(b.level).toEqual({ qtyMilli: -2_500, valueMinor: 0 });
    expect(b.movement.valueMinor).toBe(0);
  });
  it('a receipt into a deficit keeps its whole value (the books agree with the level)', () => {
    const a = receive({ qtyMilli: -1_000, valueMinor: 0 }, { qtyMilli: 1_000, valueMinor: 120 });
    expect(a.level).toEqual({ qtyMilli: 0, valueMinor: 120 });
  });
  it('refuses a non-positive quantity', () => {
    expect(() => issue({ qtyMilli: 5, valueMinor: 5 }, 0)).toThrow(StockError);
    expect(() => issue({ qtyMilli: 5, valueMinor: 5 }, -1)).toThrow(StockError);
  });
  it('handles values and quantities beyond 2^53 / 1000 without losing precision', () => {
    // 4.5e15 milli x 9e8 cents would overflow a double product
    const l: StockLevel = { qtyMilli: 4_500_000_000_000, valueMinor: 900_000_000_000 };
    const a = issue(l, 1_500_000_000_000);
    expect(a.movement.valueMinor).toBe(-300_000_000_000);
  });
});

describe('adjustTo', () => {
  const l: StockLevel = { qtyMilli: 10_000, valueMinor: 1_000 }; // 10 units at 100 cents
  it('does nothing when the count matches', () => {
    expect(adjustTo(l, 10_000)).toEqual({ level: l, movement: { qtyMilli: 0, valueMinor: 0 } });
  });
  it('a loss is an issue at the average cost', () => {
    const a = adjustTo(l, 7_000);
    expect(a.movement).toEqual({ qtyMilli: -3_000, valueMinor: -300 });
    expect(a.level).toEqual({ qtyMilli: 7_000, valueMinor: 700 });
  });
  it('a gain is valued at the average cost', () => {
    const a = adjustTo(l, 12_000);
    expect(a.movement).toEqual({ qtyMilli: 2_000, valueMinor: 200 });
    expect(a.level).toEqual({ qtyMilli: 12_000, valueMinor: 1_200 });
  });
  it('a gain with no cost to use takes the one given', () => {
    expect(adjustTo(EMPTY_LEVEL, 4_000, { gainValueMinor: 240 }).level).toEqual({
      qtyMilli: 4_000,
      valueMinor: 240,
    });
    expect(adjustTo(EMPTY_LEVEL, 4_000).level).toEqual({ qtyMilli: 4_000, valueMinor: 0 });
    // from below zero
    expect(
      adjustTo({ qtyMilli: -1_000, valueMinor: 0 }, 2_000, { gainValueMinor: 90 }).movement,
    ).toEqual({ qtyMilli: 3_000, valueMinor: 90 });
  });
  it('counting zero empties the level', () => {
    expect(adjustTo(l, 0).level).toEqual({ qtyMilli: 0, valueMinor: 0 });
  });
  it('refuses a negative count', () => {
    expect(() => adjustTo(l, -1)).toThrow(StockError);
  });
});

type Op =
  | { kind: 'receive'; qty: number; value: number }
  | { kind: 'issue'; qty: number }
  | { kind: 'count'; qty: number; gain: number };
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('receive' as const),
    qty: fc.integer({ min: 1, max: 5_000_000 }),
    value: fc.integer({ min: 0, max: 2_000_000 }),
  }),
  fc.record({ kind: fc.constant('issue' as const), qty: fc.integer({ min: 1, max: 6_000_000 }) }),
  fc.record({
    kind: fc.constant('count' as const),
    qty: fc.integer({ min: 0, max: 6_000_000 }),
    gain: fc.integer({ min: 0, max: 500_000 }),
  }),
);

describe('properties over long random sequences', () => {
  it('movements add up to the level; value is never negative; no cent is created or lost', () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 120 }), (ops) => {
        let level: StockLevel = EMPTY_LEVEL;
        let qtySum = 0;
        let valueSum = 0;
        let received = 0; // value that came in
        let gains = 0; // value created by counts
        let issued = 0; // value that went out
        for (const o of ops) {
          const step =
            o.kind === 'receive'
              ? receive(level, { qtyMilli: o.qty, valueMinor: o.value })
              : o.kind === 'issue'
                ? issue(level, o.qty)
                : adjustTo(level, o.qty, { gainValueMinor: o.gain });
          level = step.level;
          qtySum += step.movement.qtyMilli;
          valueSum += step.movement.valueMinor;
          if (o.kind === 'receive') received += step.movement.valueMinor;
          else if (step.movement.valueMinor >= 0) gains += step.movement.valueMinor;
          if (step.movement.valueMinor < 0) issued += -step.movement.valueMinor;
          // the sums of movements ARE the level
          expect(level.qtyMilli).toBe(qtySum);
          expect(level.valueMinor).toBe(valueSum);
          // value is never negative
          expect(level.valueMinor).toBeGreaterThanOrEqual(0);
        }
        // value in = value out + value left
        expect(received + gains).toBe(issued + level.valueMinor);
      }),
      { numRuns: 300 },
    );
  });

  it('issuing everything on hand empties the level exactly', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qty: fc.integer({ min: 1, max: 4_000_000 }),
            value: fc.integer({ min: 0, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        fc.integer({ min: 1, max: 5 }),
        (receipts, chunks) => {
          let level: StockLevel = EMPTY_LEVEL;
          for (const r of receipts)
            level = receive(level, { qtyMilli: r.qty, valueMinor: r.value }).level;
          // take it out in `chunks` pieces; the last takes what is left
          const total = level.qtyMilli;
          let taken = 0;
          for (let i = 0; i < chunks; i++) {
            const left = total - taken;
            const piece = i === chunks - 1 ? left : Math.min(left, Math.ceil(total / chunks));
            if (piece <= 0) break;
            level = issue(level, piece).level;
            taken += piece;
          }
          expect(level).toEqual({ qtyMilli: 0, valueMinor: 0 });
        },
      ),
    );
  });
});

describe('settleShortfall', () => {
  it('moves the cost of what was sold before it arrived', () => {
    // 2 kg sold with nothing on hand, then 10 kg arrive for $20: 2 kg of it ($4) was already sold
    const before = issue(EMPTY_LEVEL, 2_000_000).level;
    expect(before).toEqual({ qtyMilli: -2_000_000, valueMinor: 0 });
    const got = receive(before, { qtyMilli: 10_000_000, valueMinor: 2_000 });
    const s = settleShortfall(before, got.level, got.movement)!;
    expect(s.movement).toEqual({ qtyMilli: 0, valueMinor: -400 });
    expect(s.level).toEqual({ qtyMilli: 8_000_000, valueMinor: 1_600 });
  });

  it('takes the whole receipt when it does not cover the deficit, and nothing without one', () => {
    const before = { qtyMilli: -5_000, valueMinor: 0 };
    const got = receive(before, { qtyMilli: 3_000, valueMinor: 99 });
    expect(settleShortfall(before, got.level, got.movement)?.level).toEqual({
      qtyMilli: -2_000,
      valueMinor: 0,
    });
    const fine = receive(EMPTY_LEVEL, { qtyMilli: 3_000, valueMinor: 99 });
    expect(settleShortfall(EMPTY_LEVEL, fine.level, fine.movement)).toBeNull();
  });

  it('never leaves value below zero or invents any', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (deficit, qty, value) => {
          const before = { qtyMilli: -deficit, valueMinor: 0 };
          const got = receive(before, { qtyMilli: qty, valueMinor: value });
          const s = settleShortfall(before, got.level, got.movement);
          const end = s?.level ?? got.level;
          expect(end.valueMinor).toBeGreaterThanOrEqual(0);
          expect(end.valueMinor - (s?.movement.valueMinor ?? 0)).toBe(value);
          if (end.qtyMilli <= 0) expect(end.valueMinor).toBe(0);
        },
      ),
    );
  });
});

describe('adjustBy', () => {
  it('takes a loss at the average cost and values a gain at it', () => {
    const l = { qtyMilli: 2_000_000, valueMinor: 3_000 };
    expect(adjustBy(l, -500_000)).toEqual({
      level: { qtyMilli: 1_500_000, valueMinor: 2_250 },
      movement: { qtyMilli: -500_000, valueMinor: -750 },
    });
    expect(adjustBy(l, 200_000).movement).toEqual({ qtyMilli: 200_000, valueMinor: 300 });
    expect(adjustBy(l, 0).movement).toEqual({ qtyMilli: 0, valueMinor: 0 });
  });
  it('values a gain with no cost on hand at the given price', () => {
    expect(adjustBy({ qtyMilli: -100, valueMinor: 0 }, 1_100, { gainValueMinor: 55 })).toEqual({
      level: { qtyMilli: 1_000, valueMinor: 55 },
      movement: { qtyMilli: 1_100, valueMinor: 55 },
    });
    expect(adjustBy(EMPTY_LEVEL, 1_000).movement.valueMinor).toBe(0);
  });
});

describe('giveBack', () => {
  it('returns stock at the value it left with, all of it at the end', () => {
    const taken = { qtyMilli: 3_000, valueMinor: 100 };
    const a = giveBack(EMPTY_LEVEL, 1_000, taken);
    expect(a.movement).toEqual({ qtyMilli: 1_000, valueMinor: 33 });
    expect(giveBack(EMPTY_LEVEL, 3_000, taken).movement.valueMinor).toBe(100);
    expect(() => giveBack(EMPTY_LEVEL, 3_001, taken)).toThrow(/More is coming back/);
  });
});
