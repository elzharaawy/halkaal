import { describe, expect, it } from 'vitest';
import { nameMatches, orderNumberOf } from './hq-search';

describe('orderNumberOf', () => {
  it('reads a number with or without the sign', () => {
    expect(orderNumberOf('12')).toBe(12);
    expect(orderNumberOf(' #12 ')).toBe(12);
    expect(orderNumberOf('# 7')).toBe(7);
  });
  it('is not a phone number, a name or half a name', () => {
    for (const q of ['5551234567', '555123', '+15551', '12a', 'Table 4', '']) {
      expect(orderNumberOf(q)).toBeNull();
    }
  });
});

describe('nameMatches', () => {
  const rows = [
    { name: 'Tomato sauce', also: 'Prepared' },
    { name: 'Burrata & tomato', also: 'Starters' },
    { name: 'Tomatoes, old crop', also: null, archived: true },
    { name: 'Basil', also: 'Herbs' },
  ];
  const names = (q: string) => nameMatches(rows, q, (r) => r).map((r) => r.name);
  it('puts names that start with it first and archived ones last', () => {
    expect(names('tomato')).toEqual(['Tomato sauce', 'Burrata & tomato', 'Tomatoes, old crop']);
  });
  it('needs every word, wherever it stands', () => {
    expect(names('starters toma')).toEqual(['Burrata & tomato']);
    expect(names('tomato zzz')).toEqual([]);
    expect(names('   ')).toEqual([]);
  });
});
