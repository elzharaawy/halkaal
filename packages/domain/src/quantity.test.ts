import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  divRoundHalfEven,
  formatQuantity,
  milliToDecimal,
  parseQuantity,
  purchaseToBaseMilli,
} from './quantity';

describe('parseQuantity', () => {
  it('reads metric and US units into milli base units', () => {
    expect(parseQuantity('1.5 kg', 'g')).toBe(1_500_000n);
    expect(parseQuantity('500', 'g')).toBe(500_000n);
    expect(parseQuantity('2 L', 'ml')).toBe(2_000_000n);
    expect(parseQuantity('12', 'each')).toBe(12_000n);
    expect(parseQuantity('0.2 g', 'g')).toBe(200n);
    expect(parseQuantity('1 lb', 'g')).toBe(453_592n); // 453.59237 g, to the milli-gram
    expect(parseQuantity('2 oz', 'g')).toBe(56_699n); // 56.69904625 g
    expect(parseQuantity('1 gal', 'ml')).toBe(3_785_412n); // 3785.411784 ml
    expect(parseQuantity('3 fl oz', 'ml')).toBe(88_721n); // 88.7205886875 ml
    expect(parseQuantity('1,5 kg', 'g')).toBe(1_500_000n);
  });
  it('refuses nonsense and units that do not fit the item', () => {
    expect(parseQuantity('', 'g')).toBeNull();
    expect(parseQuantity('abc', 'g')).toBeNull();
    expect(parseQuantity('2 lb', 'ml')).toBeNull();
    expect(parseQuantity('1 L', 'g')).toBeNull();
    expect(parseQuantity('3 boxes', 'each')).toBeNull();
    expect(parseQuantity('1.5.2 kg', 'g')).toBeNull();
  });
  it('keeps a sign', () => {
    expect(parseQuantity('-0.3 kg', 'g')).toBe(-300_000n);
  });
});

describe('formatQuantity', () => {
  it('shows what a kitchen reads', () => {
    expect(formatQuantity(1_800_000, 'g')).toBe('1.8 kg');
    expect(formatQuantity(6_000_000, 'g')).toBe('6.0 kg');
    expect(formatQuantity(250_000, 'g')).toBe('250 g');
    expect(formatQuantity(200, 'g')).toBe('0.2 g');
    expect(formatQuantity(2_500_000, 'ml')).toBe('2.5 L');
    expect(formatQuantity(18_000, 'each')).toBe('18 each');
    expect(formatQuantity(-300_000, 'g')).toBe('-300 g');
  });
  it('milliToDecimal drops trailing zeros', () => {
    expect(milliToDecimal(1500)).toBe('1.5');
    expect(milliToDecimal(2000)).toBe('2');
    expect(milliToDecimal(-1)).toBe('-0.001');
  });
});

describe('purchaseToBaseMilli', () => {
  it('multiplies purchase units by their factor', () => {
    expect(purchaseToBaseMilli(2_000, 9_000_000)).toBe(18_000_000); // 2 cases of 9 000 ml
    expect(purchaseToBaseMilli(1_500, 1_000_000)).toBe(1_500_000); // 1.5 bags of 1 kg
  });
});

describe('properties', () => {
  it('divRoundHalfEven rounds half to even and stays within 1/2 of the exact quotient', () => {
    expect(divRoundHalfEven(5n, 2n)).toBe(2n);
    expect(divRoundHalfEven(7n, 2n)).toBe(4n);
    expect(divRoundHalfEven(-5n, 2n)).toBe(-2n);
    fc.assert(
      fc.property(fc.integer({ min: -1e9, max: 1e9 }), fc.integer({ min: 1, max: 1e6 }), (n, d) => {
        const q = Number(divRoundHalfEven(BigInt(n), BigInt(d)));
        expect(Math.abs(q - n / d)).toBeLessThanOrEqual(0.5 + 1e-9);
      }),
    );
  });
  it('formatting a whole-gram or whole-each quantity and parsing it back is lossless', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5_000_000 }), (grams) => {
        const milli = grams * 1000;
        expect(parseQuantity(formatQuantity(milli, 'g'), 'g')).toBe(BigInt(milli));
        expect(parseQuantity(formatQuantity(milli, 'each'), 'each')).toBe(BigInt(milli));
      }),
    );
  });
  it('a decimal typed in kilograms parses exactly to grams', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 999_999 }), (mg) => {
        const text = `${Math.floor(mg / 1000)}.${String(mg % 1000).padStart(3, '0')} kg`;
        expect(parseQuantity(text, 'g')).toBe(BigInt(mg) * 1000n);
      }),
    );
  });
});

import { costUnitLabel, unitCostOf, valueAtUnitCost } from './quantity';

describe('costs per kg / L / each', () => {
  it('values a quantity at a unit cost, half-even', () => {
    expect(valueAtUnitCost(1_800_000, 1_840, 'g')).toBe(3_312); // 1.8 kg at $18.40
    expect(valueAtUnitCost(2_500_000, 620, 'g')).toBe(1_550);
    expect(valueAtUnitCost(18_000, 790, 'each')).toBe(14_220);
    expect(valueAtUnitCost(500, 1_000, 'g')).toBe(0); // half a gram at $10/kg is half a cent: even -> 0
    expect(valueAtUnitCost(1_500, 1_000, 'g')).toBe(2); // 1.5 cents -> 2
  });
  it('finds the cost per kg back from a value', () => {
    expect(unitCostOf(1_800_000, 3_312, 'g')).toBe(1_840);
    expect(unitCostOf(0, 0, 'g')).toBeNull();
    expect(unitCostOf(-5, 0, 'ml')).toBeNull();
    expect(costUnitLabel('g')).toBe('kg');
    expect(costUnitLabel('ml')).toBe('L');
  });
  it('value then cost returns the cost, to within a cent', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 50_000_000 }),
        fc.integer({ min: 1, max: 100_000 }),
        (qty, cost) => {
          const v = valueAtUnitCost(qty, cost, 'g');
          const back = unitCostOf(qty, v, 'g');
          if (v > 0)
            expect(Math.abs(back! - cost)).toBeLessThanOrEqual(Math.ceil(500_000 / qty) + 1);
        },
      ),
    );
  });
});
