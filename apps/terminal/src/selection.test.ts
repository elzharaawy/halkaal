import { describe, expect, it } from 'vitest';
import { firstProblem, formatMoney, toggleOption, unitPrice, type PosItem } from './selection';

const id = (n: number) => `019b2a00-0000-7000-8000-00000000000${n}`;
const item: PosItem = {
  id: id(1),
  name: 'Steak',
  description: null,
  priceMinor: 2000,
  taxCategoryId: id(2),
  stationId: null,
  modifierGroups: [
    {
      id: id(3),
      name: 'Sauce',
      minSelect: 1,
      maxSelect: 1,
      options: [
        { id: id(4), name: 'Pepper', priceDeltaMinor: 150 },
        { id: id(5), name: 'Plain', priceDeltaMinor: 0 },
      ],
    },
    {
      id: id(6),
      name: 'Extras',
      minSelect: 0,
      maxSelect: 2,
      options: [
        { id: id(7), name: 'Egg', priceDeltaMinor: 100 },
        { id: id(8), name: 'Bacon', priceDeltaMinor: 200 },
        { id: id(9), name: 'Cheese', priceDeltaMinor: 100 },
      ],
    },
  ],
};
const [sauce, extras] = item.modifierGroups as [
  PosItem['modifierGroups'][number],
  PosItem['modifierGroups'][number],
];

describe('modifier selection', () => {
  it('requires a sauce', () => {
    expect(firstProblem(item, new Set())).toBe('Choose one for Sauce');
    expect(firstProblem(item, new Set([id(5)]))).toBeNull();
  });

  it('swaps the choice in a single-choice group', () => {
    const a = toggleOption(sauce, new Set(), id(4));
    expect([...toggleOption(sauce, a, id(5))]).toEqual([id(5)]);
    expect(toggleOption(sauce, a, id(4)).size).toBe(0);
  });

  it('stops at the maximum in a multi-choice group', () => {
    let s = new Set<string>();
    for (const o of [id(7), id(8), id(9)]) s = toggleOption(extras, s, o);
    expect([...s]).toEqual([id(7), id(8)]);
  });

  it('adds option prices to the item price', () => {
    expect(unitPrice(item, new Set([id(4), id(7)]))).toBe(2250);
  });

  it('formats dollars', () => {
    expect(formatMoney(1205)).toBe('$12.05');
    expect(formatMoney(-50)).toBe('-$0.50');
  });
});
