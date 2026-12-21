import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { StockError } from './errors';
import {
  checkNesting,
  explode,
  MAX_RECIPE_DEPTH,
  ONE_PORTION,
  recipeCost,
  validateRecipe,
  type Recipe,
  type SubRecipeLookup,
} from './recipe';

const none: SubRecipeLookup = () => null;
const portion = (lines: Recipe['lines']): Recipe => ({ yieldMilli: ONE_PORTION, lines });
const line = (stockItemId: string, qtyMilli: number, wastePpm = 0) => ({
  stockItemId,
  qtyMilli,
  wastePpm,
});

// A batch of dough makes 20 balls from 2 kg flour and 1.2 L water.
const dough: Recipe = {
  yieldMilli: 20_000,
  lines: [line('flour', 2_000_000), line('water', 1_200_000)],
};
const lookup: SubRecipeLookup = (id) => (id === 'dough' ? dough : null);
const margherita = portion([
  line('dough', 1_000),
  line('tomato', 80_000, 50_000),
  line('mozzarella', 125_000, 30_000),
]);

describe('explode', () => {
  it('multiplies by the quantity and adds waste on top', () => {
    expect(explode([{ recipe: margherita, quantityMilli: 2_000 }], none)).toEqual([
      { stockItemId: 'dough', qtyMilli: 2_000 },
      { stockItemId: 'tomato', qtyMilli: 168_000 }, // 2 × 80 g × 1.05
      { stockItemId: 'mozzarella', qtyMilli: 257_500 }, // 2 × 125 g × 1.03
    ]);
  });

  it('expands prepared items through their yield', () => {
    const used = explode([{ recipe: margherita, quantityMilli: ONE_PORTION }], lookup);
    expect(used).toContainEqual({ stockItemId: 'flour', qtyMilli: 100_000 }); // 2 kg / 20
    expect(used).toContainEqual({ stockItemId: 'water', qtyMilli: 60_000 });
    expect(used.find((u) => u.stockItemId === 'dough')).toBeUndefined();
  });

  it('adds modifier recipes and the same item from several parts once, rounded at the end', () => {
    // a third of a gram, three times: exactly 1 g, not 0.333 × 3 rounded each time
    const third: Recipe = { yieldMilli: 3_000, lines: [line('salt', 1_000)] };
    const used = explode(
      [
        { recipe: third, quantityMilli: 1_000 },
        { recipe: third, quantityMilli: 1_000 },
        { recipe: third, quantityMilli: 1_000 },
      ],
      none,
    );
    expect(used).toEqual([{ stockItemId: 'salt', qtyMilli: 1_000 }]);
  });

  it('leaves out what rounds to nothing and a quantity of zero', () => {
    expect(explode([{ recipe: margherita, quantityMilli: 0 }], none)).toEqual([]);
  });

  it('finds cycles and too deep nesting', () => {
    const loop: SubRecipeLookup = (id) =>
      id === 'a' ? portion([line('b', 1)]) : id === 'b' ? portion([line('a', 1)]) : null;
    expect(() =>
      explode([{ recipe: portion([line('a', 1_000)]), quantityMilli: 1 }], loop),
    ).toThrow(expect.objectContaining({ code: 'RECIPE_CYCLE' }));
    // a chain s0 -> s1 -> ... deeper than allowed
    const chain: SubRecipeLookup = (id) => {
      const n = Number(id.slice(1));
      return n < MAX_RECIPE_DEPTH + 2 ? portion([line(`s${n + 1}`, 1_000)]) : null;
    };
    expect(() =>
      explode([{ recipe: portion([line('s0', 1_000)]), quantityMilli: 1 }], chain),
    ).toThrow(expect.objectContaining({ code: 'RECIPE_TOO_DEEP' }));
  });

  it('is linear: n portions use n times one portion, within rounding', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qty: fc.integer({ min: 1, max: 5_000_000 }),
            waste: fc.integer({ min: 0, max: 900_000 }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 200 }),
        (lines, yieldMilli, n) => {
          const recipe: Recipe = {
            yieldMilli,
            lines: lines.map((l, i) => line(`i${i}`, l.qty, l.waste)),
          };
          const many = explode([{ recipe, quantityMilli: n * 1_000 }], none);
          const parts = Array.from({ length: n }, () => ({ recipe, quantityMilli: 1_000 }));
          // the same quantity split into parts rounds once: identical
          expect(explode(parts, none)).toEqual(many);
        },
      ),
    );
  });
});

describe('checks', () => {
  it('refuses a recipe that cannot be right', () => {
    for (const bad of [
      { yieldMilli: 0, lines: [] },
      portion([line('a', 0)]),
      portion([line('a', 10, 950_000)]),
      portion([line('a', 10), line('a', 5)]),
    ])
      expect(() => validateRecipe(bad)).toThrow(StockError);
    expect(() => validateRecipe(portion([]))).not.toThrow();
  });

  it('refuses a prepared item made from itself, directly or through another', () => {
    expect(() => checkNesting(portion([line('dough', 1)]), none, 'dough')).toThrow(
      expect.objectContaining({ code: 'RECIPE_CYCLE' }),
    );
    const sauce = portion([line('dough', 1)]);
    const via: SubRecipeLookup = (id) => (id === 'sauce' ? sauce : null);
    expect(() => checkNesting(portion([line('sauce', 1)]), via, 'dough')).toThrow(
      expect.objectContaining({ code: 'RECIPE_CYCLE' }),
    );
    expect(() => checkNesting(margherita, lookup)).not.toThrow();
  });
});

describe('recipeCost', () => {
  const levels: Record<string, { qtyMilli: number; valueMinor: number }> = {
    flour: { qtyMilli: 25_000_000, valueMinor: 2_500 }, // $1.00 / kg
    water: { qtyMilli: 1_000_000, valueMinor: 0 },
    tomato: { qtyMilli: 10_000_000, valueMinor: 1_700 }, // $1.70 / kg
    mozzarella: { qtyMilli: 5_000_000, valueMinor: 4_800 }, // $9.60 / kg
  };
  const costOf = (id: string) => levels[id] ?? null;

  it('costs one portion through prepared items, waste included', () => {
    const c = recipeCost(margherita, ONE_PORTION, costOf, lookup);
    // dough: 100 g flour = 10 cents; tomato 84 g = 14.28; mozzarella 128.75 g = 123.6
    expect(c.lines.map((l) => l.costMinor)).toEqual([10, 14, 124]);
    expect(c.costMinor).toBe(148); // 10 + 14.28 + 123.6 = 147.88
    expect(c.complete).toBe(true);
  });

  it('reports what has no cost instead of guessing', () => {
    const c = recipeCost(
      portion([line('tomato', 100_000), line('saffron', 200)]),
      ONE_PORTION,
      costOf,
      none,
    );
    expect(c.complete).toBe(false);
    expect(c.missing).toEqual(['saffron']);
    expect(c.lines[1]?.costMinor).toBeNull();
    expect(c.costMinor).toBe(17);
  });
});
