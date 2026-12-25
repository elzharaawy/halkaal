import type { MenuItem } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { adjustPrice, applyToMany, cellKey, cellState, planOf } from './bulk-edit';

const item = (id: string, over: Partial<MenuItem> = {}): MenuItem => ({
  id,
  categoryId: 'c',
  taxCategoryId: 'tax-1',
  stationId: 'pizza',
  name: `Item ${id}`,
  description: null,
  basePriceMinor: 1250,
  sortOrder: 0,
  isActive: true,
  online: true,
  photoId: null,
  modifierGroupIds: [],
  overrides: [{ locationId: 'b', priceMinor: 1300, isAvailable: false }],
  ...over,
});
const places = [
  { id: 'a', name: 'Camden' },
  { id: 'b', name: 'Shoreditch' },
];
const menu = {
  items: [item('1'), item('2')],
  taxCategories: [
    { id: 'tax-1', name: 'Sales tax', ratePpm: 88_750, isActive: true },
    { id: 'tax-0', name: 'No tax', ratePpm: 0, isActive: true },
  ],
  stations: [{ id: 'pizza', name: 'Pizza oven', sortOrder: 0, isActive: true }],
};
const k = cellKey;

describe('bulk edit', () => {
  it('counts only real changes', () => {
    const same = {
      [k('1', 'base')]: '12.5',
      [k('1', 'price:b')]: '13.00',
      [k('1', 'sale:b')]: 'no',
    };
    expect(planOf(menu, places, same)).toEqual({ items: [], preview: [], invalid: 0 });
  });

  it('sends each change with what it replaces, and shows it first', () => {
    const plan = planOf(menu, places, {
      [k('1', 'base')]: '14',
      [k('1', 'price:a')]: '15.00',
      [k('1', 'price:b')]: '',
      [k('1', 'station')]: '',
      [k('2', 'tax')]: 'tax-0',
      [k('2', 'sale:b')]: 'yes',
    });
    expect(plan.items).toEqual([
      {
        itemId: '1',
        basePriceMinor: { from: 1250, to: 1400 },
        stationId: { from: 'pizza', to: null },
        locations: [
          { locationId: 'a', priceMinor: { from: null, to: 1500 } },
          { locationId: 'b', priceMinor: { from: 1300, to: null } },
        ],
      },
      {
        itemId: '2',
        taxCategoryId: { from: 'tax-1', to: 'tax-0' },
        locations: [{ locationId: 'b', isAvailable: { from: false, to: true } }],
      },
    ]);
    expect(plan.preview.map((r) => [r.what, r.from, r.to, r.note])).toEqual([
      ['Standard price', '$12.50', '$14.00', 'Not at Camden: own price'],
      ['Price · Camden', '$12.50 (standard)', '$15.00', null],
      ['Price · Shoreditch', '$13.00', '$14.00 (standard)', null],
      ['Station', 'Pizza oven', 'No station', null],
      ['Tax', 'Sales tax 8.875%', 'No tax 0%', null],
      ['On sale · Shoreditch', 'Sold out', 'On sale', null],
    ]);
  });

  it('does not save a price it cannot read', () => {
    const edits = { [k('1', 'base')]: '', [k('1', 'price:a')]: 'abc', [k('2', 'base')]: '-1' };
    expect(planOf(menu, places, edits)).toMatchObject({ items: [], invalid: 3 });
    expect(cellState(menu.items[0]!, 'price:a', edits)).toMatchObject({ invalid: true });
  });

  it.each([
    ['13', 1300],
    ['+5%', 1312], // 1312.5, half to even
    ['-10%', 1125],
    ['+0.50', 1300],
    ['- 0.50', 1200],
    ['-20', null],
    ['-101%', null],
    ['+x%', null],
    ['', null],
  ])('changes $12.50 by "%s"', (rule, expected) => {
    expect(adjustPrice(1250, rule)).toBe(expected);
  });

  it('changes a column of many items, from the price each has there', () => {
    const next = applyToMany(menu.items, 'price:a', '+10%', { [k('2', 'base')]: '20.00' })!;
    expect(next[k('1', 'price:a')]).toBe('13.75');
    expect(next[k('2', 'price:a')]).toBe('22.00');
    expect(applyToMany(menu.items, 'price:b', '-13.50', {})).toBeNull();
    expect(applyToMany(menu.items, 'sale:a', 'no', {})![k('2', 'sale:a')]).toBe('no');
  });
});
