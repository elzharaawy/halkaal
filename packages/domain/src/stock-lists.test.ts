import { describe, expect, it } from 'vitest';
import { recipeDiff, recipeYieldText } from './stock-lists';

const line = (stockItemId: string, qtyMilli: number, wastePpm = 0) => ({
  stockItemId,
  qtyMilli,
  wastePpm,
});

describe('recipeDiff', () => {
  it('calls everything new in a first version, and nothing changed when only the order did', () => {
    const v = { yieldMilli: 1_000, lines: [line('a', 1), line('b', 2)] };
    expect(recipeDiff(null, v)).toEqual({
      yield: null,
      lines: [
        { stockItemId: 'a', from: null, to: { qtyMilli: 1, wastePpm: 0 } },
        { stockItemId: 'b', from: null, to: { qtyMilli: 2, wastePpm: 0 } },
      ],
    });
    expect(recipeDiff(v, { ...v, lines: v.lines.toReversed() }).lines).toEqual([]);
  });

  it('finds what was added, changed and taken out, also when an ingredient is in twice', () => {
    const d = recipeDiff(
      { yieldMilli: 1_000, lines: [line('a', 1), line('a', 5), line('b', 2)] },
      { yieldMilli: 2_000, lines: [line('a', 1), line('b', 2, 30_000), line('c', 9)] },
    );
    expect(d.yield).toEqual({ from: 1_000, to: 2_000 });
    expect(d.lines.map((l) => [l.stockItemId, l.from?.qtyMilli, l.to?.qtyMilli])).toEqual([
      ['b', 2, 2],
      ['c', undefined, 9],
      ['a', 5, undefined],
    ]);
  });

  it('says what a batch makes in words', () => {
    expect(recipeYieldText({ yield: { from: 1_000, to: 4_000 }, baseUnit: null })).toBe(
      'Makes 1 portion → 4 portions',
    );
    expect(recipeYieldText({ yield: null, baseUnit: 'g' })).toBeNull();
  });
});
