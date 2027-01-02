import { describe, expect, it } from 'vitest';
import { salesAccountHint } from './menu-schemas';

const accounts = [
  { id: 'food', code: '4000', name: 'Food sales' },
  { id: 'drinks', code: '4010', name: 'Beverage sales' },
  { id: 'wine', code: '4020', name: 'Wine sales' },
];
const hint = (name: string, revenueAccountId: string | null, isAlcohol = false) =>
  salesAccountHint({ name, revenueAccountId, isAlcohol }, accounts);

describe('salesAccountHint', () => {
  it('names drinks that sell as food, also when no account was chosen', () => {
    expect(hint('Cocktails', null)).toBe('Looks like drinks, but sells to 4000 Food sales.');
    expect(hint('Soft drinks', 'food')).not.toBeNull();
    expect(hint('Hot Beverages', null)).not.toBeNull();
    expect(hint('The cellar', null, true)).not.toBeNull();
  });

  it('names food that sells as drinks', () => {
    expect(hint('Starters', 'drinks')).toBe('Looks like food, but sells to 4010 Beverage sales.');
  });

  it('leaves the rest alone', () => {
    expect(hint('Cocktails', 'drinks')).toBeNull();
    expect(hint('Red wine', 'wine')).toBeNull();
    expect(hint('Mains', null)).toBeNull();
    expect(hint('Specials', null)).toBeNull();
    expect(hint('Specials', 'drinks')).toBeNull();
    // Both, or a word that only contains one.
    expect(hint('Beer & burgers', null)).toBeNull();
    expect(hint('Steaks', null)).toBeNull();
  });
});
