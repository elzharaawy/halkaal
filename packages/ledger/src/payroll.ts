import type { CurrencyCode } from '@tably/domain';
import { LedgerError } from './errors';
import type { JournalEntryDraft, JournalLineDraft } from './types';

/*
 * A pay run in the books (docs/phase-6-plan.md §7, slice 7). The payroll provider works out taxes and net pay; Tably
 * posts its numbers, one entry per location, dated the pay date:
 *
 *   Dr 7000 Wages and salaries          gross wages (tips not included)
 *   Dr 7010 Employer payroll taxes      what the employer pays on top
 *   Dr 7020 Employee benefits           the employer's share of benefits
 *   Dr 2200 Tips payable                card tips paid out through payroll (closing what the sales held)
 *   Cr 1100 Bank                        net pay, plus the taxes when the provider pays them over
 *   Cr 2410 Payroll taxes payable       the taxes, when the business pays them itself
 *   Cr 2420 Payroll deductions payable  employee deductions and the employer's benefits, paid on by the business
 *
 * It balances because net pay = gross + tips - employee taxes - deductions, which the import checks for every person.
 */

export interface PayrollAmounts {
  readonly grossMinor: number;
  readonly tipsMinor: number;
  readonly employeeTaxesMinor: number;
  readonly deductionsMinor: number;
  readonly netMinor: number;
  readonly employerTaxesMinor: number;
  readonly employerBenefitsMinor: number;
}

export interface PayrollEntryInput {
  readonly orgId: string;
  readonly businessId: string;
  readonly locationId: string;
  readonly locationName: string;
  readonly payRunId: string;
  readonly periodLabel: string;
  readonly payDate: string;
  readonly currency: CurrencyCode;
  readonly amounts: PayrollAmounts;
  /** The provider pays the taxes over (Gusto does): they leave the bank with the net pay. */
  readonly taxesRemittedByProvider: boolean;
  readonly accounts: {
    readonly wages: string;
    readonly employerTaxes: string;
    readonly benefits: string;
    readonly tips: string;
    readonly bank: string;
    readonly taxesPayable: string;
    readonly deductionsPayable: string;
  };
}

const AMOUNT_KEYS = [
  'grossMinor',
  'tipsMinor',
  'employeeTaxesMinor',
  'deductionsMinor',
  'netMinor',
  'employerTaxesMinor',
  'employerBenefitsMinor',
] as const;

/** Why one person's (or a location's) numbers cannot be posted, or null when they add up. */
export function payrollAmountsProblem(a: PayrollAmounts): string | null {
  for (const k of AMOUNT_KEYS)
    if (!Number.isSafeInteger(a[k]) || a[k] < 0) return `${k} must be whole cents of 0 or more`;
  const expected = a.grossMinor + a.tipsMinor - a.employeeTaxesMinor - a.deductionsMinor;
  if (expected !== a.netMinor)
    return `Net pay should be gross + tips - employee taxes - deductions = ${expected} cents, not ${a.netMinor}`;
  return null;
}

/** Adds people's (or locations') amounts together. */
export function sumPayroll(list: readonly PayrollAmounts[]): PayrollAmounts {
  const out = Object.fromEntries(AMOUNT_KEYS.map((k) => [k, 0])) as Record<
    (typeof AMOUNT_KEYS)[number],
    number
  >;
  for (const a of list) for (const k of AMOUNT_KEYS) out[k] += a[k];
  return out;
}

/** What leaves the bank for these amounts. */
export const payrollBankMinor = (a: PayrollAmounts, taxesRemittedByProvider: boolean) =>
  a.netMinor + (taxesRemittedByProvider ? a.employeeTaxesMinor + a.employerTaxesMinor : 0);

/** The pay run's entry for one location; null when there is nothing to post there. */
export function payrollEntry(input: PayrollEntryInput): JournalEntryDraft | null {
  const a = input.amounts;
  const problem = payrollAmountsProblem(a);
  if (problem) throw new LedgerError('INVALID_AMOUNT', problem);
  const { accounts } = input;
  const taxes = a.employeeTaxesMinor + a.employerTaxesMinor;
  const lines: JournalLineDraft[] = [
    { accountId: accounts.wages, debitMinor: a.grossMinor, memo: 'Gross wages' },
    { accountId: accounts.employerTaxes, debitMinor: a.employerTaxesMinor, memo: 'Employer taxes' },
    {
      accountId: accounts.benefits,
      debitMinor: a.employerBenefitsMinor,
      memo: 'Employer benefits',
    },
    { accountId: accounts.tips, debitMinor: a.tipsMinor, memo: 'Tips paid through payroll' },
    {
      accountId: accounts.bank,
      creditMinor: payrollBankMinor(a, input.taxesRemittedByProvider),
      memo: input.taxesRemittedByProvider ? 'Net pay and taxes' : 'Net pay',
    },
    {
      accountId: accounts.taxesPayable,
      creditMinor: input.taxesRemittedByProvider ? 0 : taxes,
      memo: 'Payroll taxes to pay',
    },
    {
      accountId: accounts.deductionsPayable,
      creditMinor: a.deductionsMinor + a.employerBenefitsMinor,
      memo: 'Deductions and benefits to pay on',
    },
  ].filter((l) => (l.debitMinor ?? l.creditMinor ?? 0) > 0);
  if (lines.length === 0) return null;
  return {
    orgId: input.orgId,
    businessId: input.businessId,
    locationId: input.locationId,
    entryDate: input.payDate,
    description: `Payroll ${input.periodLabel} · ${input.locationName}`,
    currency: input.currency,
    sourceType: 'pay_run',
    sourceId: `${input.payRunId}:${input.locationId}`,
    lines,
  };
}
