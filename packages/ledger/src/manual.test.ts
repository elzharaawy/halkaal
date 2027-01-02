import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { trialBalance } from './balances';
import { LedgerError } from './errors';
import { manualEntry, manualEntryProblem, type ManualLine } from './manual';
import { post } from './post';
import type { Account } from './types';

const ORG = '01900000-0000-7000-8000-000000000001';
const BIZ = '01900000-0000-7000-8000-000000000002';

const acc = (id: string, code: string, type: Account['type'], isActive = true): Account => ({
  id,
  businessId: BIZ,
  code,
  name: code,
  type,
  currency: 'USD',
  isActive,
});
const chart = [
  acc('cash', '1000', 'asset'),
  acc('bank', '1100', 'asset'),
  acc('tips', '2200', 'liability'),
  acc('accrued', '2400', 'liability'),
  acc('rent', '6000', 'expense'),
  acc('old', '6900', 'expense', false),
  { ...acc('other', '6000', 'expense'), businessId: '01900000-0000-7000-8000-000000000009' },
];
const input = (lines: ManualLine[]) => ({
  orgId: ORG,
  businessId: BIZ,
  locationId: null,
  entryDate: '2026-12-31',
  description: 'Accrual · December rent',
  currency: 'USD' as const,
  requestId: 'req-1',
  lines,
});
const line = (accountId: string, debitMinor: number, creditMinor = 0): ManualLine => ({
  accountId,
  debitMinor,
  creditMinor,
});

describe('manualEntry', () => {
  it('builds a manual-source entry that posts', () => {
    const draft = manualEntry(input([line('rent', 250_000), line('accrued', 0, 250_000)]), chart);
    expect(draft.sourceType).toBe('manual');
    expect(draft.sourceId).toBe('req-1');
    const entry = post(draft, chart);
    expect(entry.totalMinor).toBe(250_000);
  });

  it.each([
    [[line('rent', 100)], 'TOO_FEW_LINES'],
    [[line('rent', 100, 100), line('accrued', 0, 0)], 'BOTH_SIDES'],
    [[line('rent', 0), line('accrued', 0, 0)], 'NO_SIDE'],
    [[line('rent', -5), line('accrued', 0, -5)], 'INVALID_AMOUNT'],
    [[line('other', 100), line('accrued', 0, 100)], 'UNKNOWN_ACCOUNT'],
    [[line('old', 100), line('accrued', 0, 100)], 'INACTIVE_ACCOUNT'],
    [[line('tips', 100), line('cash', 0, 100)], 'SYSTEM_ACCOUNT'],
    [[line('rent', 100), line('accrued', 0, 99)], 'UNBALANCED'],
  ] as const)('refuses %j with %s', (lines, code) => {
    expect(manualEntryProblem(BIZ, lines, chart)?.code).toBe(code);
    expect(() => manualEntry(input([...lines]), chart)).toThrow(LedgerError);
  });

  it('any balanced set of lines on non-system accounts posts and keeps the books balanced', () => {
    const usable = ['cash', 'bank', 'accrued', 'rent'];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            accountId: fc.constantFrom(...usable),
            amount: fc.integer({ min: 1, max: 10_000_000 }),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        fc.constantFrom(...usable),
        (debits, creditAccount) => {
          const total = debits.reduce((s, d) => s + d.amount, 0);
          const lines = [
            ...debits.map((d) => line(d.accountId, d.amount)),
            line(creditAccount, 0, total),
          ];
          expect(manualEntryProblem(BIZ, lines, chart)).toBeNull();
          const entry = post(manualEntry(input(lines), chart), chart);
          const tb = trialBalance([entry], chart);
          expect(tb.totalDebitMinor).toBe(tb.totalCreditMinor);
        },
      ),
    );
  });
});
