import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { payrollAmountsProblem, payrollEntry, sumPayroll, type PayrollAmounts } from './payroll';
import { post } from './post';
import type { Account } from './types';

const BIZ = '01900000-0000-7000-8000-000000000002';
const acc = (id: string, code: string, type: Account['type']): Account => ({
  id,
  businessId: BIZ,
  code,
  name: code,
  type,
  currency: 'USD',
  isActive: true,
});
const chart = [
  acc('bank', '1100', 'asset'),
  acc('tips', '2200', 'liability'),
  acc('taxes', '2410', 'liability'),
  acc('deductions', '2420', 'liability'),
  acc('wages', '7000', 'expense'),
  acc('ertax', '7010', 'expense'),
  acc('benefits', '7020', 'expense'),
];
const accounts = {
  wages: 'wages',
  employerTaxes: 'ertax',
  benefits: 'benefits',
  tips: 'tips',
  bank: 'bank',
  taxesPayable: 'taxes',
  deductionsPayable: 'deductions',
};
const input = (amounts: PayrollAmounts, taxesRemittedByProvider = true) => ({
  orgId: '01900000-0000-7000-8000-000000000001',
  businessId: BIZ,
  locationId: '01900000-0000-7000-8000-000000000003',
  locationName: 'Camden High St',
  payRunId: '01900000-0000-7000-8000-000000000009',
  periodLabel: 'Dec 8 – Dec 21',
  payDate: '2026-12-26',
  currency: 'USD' as const,
  amounts,
  taxesRemittedByProvider,
  accounts,
});
const side = (lines: readonly { accountId: string; debitMinor?: number; creditMinor?: number }[]) =>
  Object.fromEntries(lines.map((l) => [l.accountId, (l.debitMinor ?? 0) - (l.creditMinor ?? 0)]));

/** Amounts that add up: net worked out from the rest. */
const amounts = fc
  .record({
    grossMinor: fc.integer({ min: 0, max: 5_000_000 }),
    tipsMinor: fc.integer({ min: 0, max: 1_000_000 }),
    employerTaxesMinor: fc.integer({ min: 0, max: 500_000 }),
    employerBenefitsMinor: fc.integer({ min: 0, max: 500_000 }),
    taxShare: fc.integer({ min: 0, max: 40 }),
    deductionShare: fc.integer({ min: 0, max: 20 }),
  })
  .map((r): PayrollAmounts => {
    const pay = r.grossMinor + r.tipsMinor;
    const employeeTaxesMinor = Math.floor((pay * r.taxShare) / 100);
    const deductionsMinor = Math.floor((pay * r.deductionShare) / 100);
    return {
      grossMinor: r.grossMinor,
      tipsMinor: r.tipsMinor,
      employeeTaxesMinor,
      deductionsMinor,
      netMinor: pay - employeeTaxesMinor - deductionsMinor,
      employerTaxesMinor: r.employerTaxesMinor,
      employerBenefitsMinor: r.employerBenefitsMinor,
    };
  });

describe('payrollEntry', () => {
  it('posts wages, employer taxes, benefits and tips against the bank and what is still owed', () => {
    const e = payrollEntry(
      input({
        grossMinor: 107_969,
        tipsMinor: 161_250,
        employeeTaxesMinor: 30_000,
        deductionsMinor: 8_115,
        netMinor: 231_104,
        employerTaxesMinor: 9_000,
        employerBenefitsMinor: 2_500,
      }),
    )!;
    expect(e.sourceType).toBe('pay_run');
    expect(e.entryDate).toBe('2026-12-26');
    expect(side(post(e, chart).lines)).toEqual({
      wages: 107_969,
      ertax: 9_000,
      benefits: 2_500,
      tips: 161_250,
      bank: -(231_104 + 30_000 + 9_000),
      deductions: -(8_115 + 2_500),
    });
  });

  it('keeps the taxes owed in 2410 when the business pays them itself', () => {
    const e = payrollEntry(
      input(
        {
          grossMinor: 100_000,
          tipsMinor: 0,
          employeeTaxesMinor: 20_000,
          deductionsMinor: 0,
          netMinor: 80_000,
          employerTaxesMinor: 8_000,
          employerBenefitsMinor: 0,
        },
        false,
      ),
    )!;
    expect(side(post(e, chart).lines)).toEqual({
      wages: 100_000,
      ertax: 8_000,
      bank: -80_000,
      taxes: -28_000,
    });
  });

  it('refuses numbers that do not add up, and posts nothing for nothing', () => {
    const zero = sumPayroll([]);
    expect(payrollEntry(input(zero))).toBeNull();
    expect(payrollAmountsProblem({ ...zero, grossMinor: 100, netMinor: 99 })).toMatch(/Net pay/);
    expect(() => payrollEntry(input({ ...zero, grossMinor: 100, netMinor: 99 }))).toThrow(
      /Net pay/,
    );
    expect(payrollAmountsProblem({ ...zero, tipsMinor: -1, netMinor: -1 })).toMatch(/0 or more/);
  });

  it('always balances, whoever pays the taxes over, and per location adds up to the whole', () => {
    fc.assert(
      fc.property(
        fc.array(amounts, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        (list, remits) => {
          for (const a of list) {
            const e = payrollEntry(input(a, remits));
            if (e) post(e, chart);
          }
          const whole = sumPayroll(list);
          expect(payrollAmountsProblem(whole)).toBeNull();
          const e = payrollEntry(input(whole, remits));
          if (e) expect(() => post(e, chart)).not.toThrow();
        },
      ),
    );
  });
});
