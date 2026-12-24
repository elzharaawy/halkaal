import { type PublicMenu } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { addLine, choicesFit, estimateLine, loadBasket, saveBasket, setQuantity } from './basket';

const id = (n: number) => `019b2a00-0000-7000-8000-${String(n).padStart(12, '0')}`;
const menu: PublicMenu = {
  categories: [
    {
      id: id(1),
      name: 'Pizza',
      items: [
        {
          id: id(10),
          name: 'Margherita',
          description: null,
          priceMinor: 1_500,
          photoId: null,
          modifierGroups: [
            {
              id: id(20),
              name: 'Size',
              minSelect: 1,
              maxSelect: 1,
              options: [
                { id: id(21), name: 'Regular', priceDeltaMinor: 0 },
                { id: id(22), name: 'Large', priceDeltaMinor: 300 },
              ],
            },
          ],
        },
      ],
    },
  ],
};
const line = (over = {}) => ({
  menuItemId: id(10),
  quantity: 1,
  modifierOptionIds: [id(22)],
  ...over,
});

describe('basket', () => {
  it('merges the same item with the same choices, and keeps different ones apart', () => {
    let b = addLine([], line());
    b = addLine(b, line({ quantity: 2 }));
    b = addLine(b, line({ modifierOptionIds: [id(21)] }));
    b = addLine(b, line({ note: 'well done' }));
    expect(b.map((l) => l.quantity)).toEqual([3, 1, 1]);
    expect(addLine([line({ quantity: 49 })], line({ quantity: 5 }))[0]!.quantity).toBe(50);
    expect(setQuantity(b, 0, 0)).toHaveLength(2);
    expect(setQuantity(b, 1, 70)[1]!.quantity).toBe(50);
  });

  it('estimates from the menu and knows a line that is gone', () => {
    expect(estimateLine(menu, line({ quantity: 2 }))).toBe(3_600);
    expect(estimateLine(menu, line({ menuItemId: id(99) }))).toBeNull();
  });

  it('checks modifier rules', () => {
    const groups = menu.categories[0]!.items[0]!.modifierGroups;
    expect(choicesFit(groups, [id(21)])).toBe(true);
    expect(choicesFit(groups, [])).toBe(false);
    expect(choicesFit(groups, [id(21), id(22)])).toBe(false);
  });

  it('stores per storefront and ignores anything that is not a basket', () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    saveBasket(storage, 'a', [line()]);
    expect(loadBasket(storage, 'a')).toEqual([line()]);
    expect(loadBasket(storage, 'b')).toEqual([]);
    data.set('tably-basket:c', '{"not":"a basket"}');
    expect(loadBasket(storage, 'c')).toEqual([]);
    data.set('tably-basket:d', 'not json');
    expect(loadBasket(storage, 'd')).toEqual([]);
    saveBasket(storage, 'a', []);
    expect(data.has('tably-basket:a')).toBe(false);
  });
});
