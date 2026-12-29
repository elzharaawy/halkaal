import type { PosMenu } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { findItems, pressQuantity, quantityOf } from './quick-add';

const menu = {
  categories: [
    { name: 'Starters', items: [{ name: 'Tomato soup' }, { name: 'Burrata & tomato' }] },
    { name: 'Coffee', items: [{ name: 'Caffè latte' }, { name: 'Espresso' }] },
    { name: 'Drinks', items: [{ name: 'Tomato juice' }, { name: 'Iced latte' }] },
  ],
} as unknown as PosMenu;
const found = (q: string) => findItems(menu, q)?.map((i) => i.name) ?? null;

describe('finding an item by name', () => {
  it('looks in every category, and puts names that start with it first', () => {
    expect(found('tomato')).toEqual(['Tomato soup', 'Tomato juice', 'Burrata & tomato']);
  });

  it('does not mind capitals, accents or the order of the words', () => {
    expect(found('CAFFE')).toEqual(['Caffè latte']);
    expect(found('latte caf')).toEqual(['Caffè latte']);
  });

  it('is not searching while nothing is typed, and says so apart from finding nothing', () => {
    expect(found('')).toBeNull();
    expect(found('   ')).toBeNull();
    expect(found('pizza')).toEqual([]);
  });
});

describe('the quantity pad', () => {
  const type = (keys: string) => [...keys].reduce(pressQuantity, '');

  it('is 1 until something is typed', () => {
    expect(quantityOf('')).toBe(1);
    expect(quantityOf(type('0'))).toBe(1);
  });

  it('reads 12 as twelve, and takes no more than 99', () => {
    expect(quantityOf(type('12'))).toBe(12);
    expect(quantityOf(type('10'))).toBe(10);
    expect(quantityOf(type('99'))).toBe(99);
    expect(quantityOf(type('123'))).toBe(12);
  });
});
