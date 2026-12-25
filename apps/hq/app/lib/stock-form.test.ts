import { describe, expect, it } from 'vitest';
import { readItemFields, readOpening } from './stock-form';

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe('the stock item form', () => {
  it('reads levels in kg / L / each, and blank as no alert and no maximum', () => {
    const read = (f: Record<string, string>) => readItemFields(form(f), 'g');
    expect(read({ name: 'Flour', category: 'food', par: '5', max: '20 kg' })).toMatchObject({
      ok: true,
      value: { parMilli: 5_000_000, maxMilli: 20_000_000, ownCategory: null, area: null },
    });
    expect(read({ name: 'Flour', category: 'food' })).toMatchObject({
      value: { parMilli: null, maxMilli: null },
    });
    expect(read({ par: 'lots' }).ok).toBe(false);
    expect(read({ max: '0' }).ok).toBe(false);
  });

  it('reads opening stock with its cost per unit, both or neither', () => {
    const read = (f: Record<string, string>) =>
      readOpening(form({ openingLocationId: 'l1', ...f }), 'g');
    expect(read({ openingQty: '1.8', openingCost: '18.40' })).toEqual({
      ok: true,
      value: { locationId: 'l1', qtyMilli: 1_800_000, valueMinor: 3_312 },
    });
    expect(read({})).toEqual({ ok: true, value: undefined });
    expect(read({ openingQty: '0' })).toEqual({ ok: true, value: undefined });
    expect(read({ openingQty: '2' }).ok).toBe(false);
    expect(read({ openingCost: '2' }).ok).toBe(false);
    expect(read({ openingQty: '2', openingCost: '0' })).toMatchObject({
      value: { valueMinor: 0 },
    });
    expect(read({ openingQty: 'some', openingCost: '2' }).ok).toBe(false);
  });
});
