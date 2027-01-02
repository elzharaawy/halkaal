import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { billTotals, workOutBillLine, type BillLineAmounts } from './bill-lines';

const line = (over: Partial<BillLineAmounts> = {}): BillLineAmounts => ({
  qtyMilli: 1_000,
  unitPriceMinor: 10_000,
  discountPpm: null,
  discountMinor: null,
  taxRatePpm: 0,
  taxMinor: null,
  ...over,
});

describe('a line of a supplier bill', () => {
  it("is the plan's example, to the cent", () => {
    const gloves = line({
      qtyMilli: 4_000,
      unitPriceMinor: 1_250,
      discountPpm: 100_000,
      taxRatePpm: 88_750,
    });
    const repair = line({ unitPriceMinor: 12_000 });
    expect(workOutBillLine(gloves)).toEqual({
      grossMinor: 5_000,
      discountMinor: 500,
      netMinor: 4_500,
      taxMinor: 399,
      totalMinor: 4_899,
      problem: null,
    });
    expect(billTotals([gloves, repair])).toEqual({
      grossMinor: 17_000,
      discountMinor: 500,
      taxMinor: 399,
      totalMinor: 16_899,
      problem: null,
    });
  });

  it('takes a full discount and no more, no tax, and three decimals of quantity', () => {
    expect(workOutBillLine(line({ discountMinor: 10_000, taxRatePpm: 88_750 }))).toMatchObject({
      netMinor: 0,
      taxMinor: 0,
      totalMinor: 0,
      problem: null,
    });
    expect(workOutBillLine(line({ discountPpm: 1_000_000 }))).toMatchObject({ totalMinor: 0 });
    expect(workOutBillLine(line({ discountMinor: 10_001 })).problem).toBe('DISCOUNT_TOO_BIG');
    expect(workOutBillLine(line({ qtyMilli: 1_125, unitPriceMinor: 800 })).totalMinor).toBe(900);
  });

  it('rounds half a cent to the even one', () => {
    // 0.5 × $0.25 = 12.5 cents, 0.5 × $0.27 = 13.5 cents
    expect(workOutBillLine(line({ qtyMilli: 500, unitPriceMinor: 25 })).totalMinor).toBe(12);
    expect(workOutBillLine(line({ qtyMilli: 500, unitPriceMinor: 27 })).totalMinor).toBe(14);
    // 5% of $0.50 is 2.5 cents, of $0.70 3.5 cents
    expect(workOutBillLine(line({ unitPriceMinor: 50, taxRatePpm: 50_000 })).taxMinor).toBe(2);
    expect(workOutBillLine(line({ unitPriceMinor: 70, taxRatePpm: 50_000 })).taxMinor).toBe(4);
    expect(workOutBillLine(line({ unitPriceMinor: 50, discountPpm: 50_000 })).discountMinor).toBe(
      2,
    );
  });

  it('lets the tax be typed over by 5 cents, not by 6, and never below nothing', () => {
    const taxed = (taxMinor: number) => workOutBillLine(line({ taxRatePpm: 88_750, taxMinor })); // $8.88 worked out
    expect(taxed(893)).toMatchObject({ taxMinor: 893, totalMinor: 10_893, problem: null });
    expect(taxed(883).problem).toBeNull();
    expect(taxed(894).problem).toBe('TAX_TOO_FAR');
    expect(taxed(882).problem).toBe('TAX_TOO_FAR');
    expect(workOutBillLine(line({ taxMinor: 5 })).problem).toBeNull();
    expect(workOutBillLine(line({ taxMinor: -1 })).problem).toBe('TAX_TOO_FAR');
  });

  it('adds up to the bill, whatever the lines', () => {
    const any = fc.record({
      qtyMilli: fc.integer({ min: 1, max: 1_000_000_000 }),
      unitPriceMinor: fc.integer({ min: 0, max: 1_000_000_000 }),
      discountPpm: fc.option(fc.integer({ min: 0, max: 1_000_000 })),
      discountMinor: fc.constant(null),
      taxRatePpm: fc.integer({ min: 0, max: 1_000_000 }),
      taxMinor: fc.constant(null),
    });
    fc.assert(
      fc.property(fc.array(any, { minLength: 1, maxLength: 20 }), (lines) => {
        const t = billTotals(lines);
        const worked = lines.map(workOutBillLine);
        expect(t.totalMinor).toBe(worked.reduce((n, l) => n + l.totalMinor, 0));
        expect(t.totalMinor).toBe(t.grossMinor - t.discountMinor + t.taxMinor);
        for (const l of worked) {
          expect(Number.isSafeInteger(l.totalMinor)).toBe(true);
          expect(l.discountMinor).toBeLessThanOrEqual(l.grossMinor);
          expect(l.netMinor).toBeGreaterThanOrEqual(0);
          expect(l.problem).toBeNull();
        }
      }),
    );
  });
});
