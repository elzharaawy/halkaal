import { ACCOUNT_TYPES } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { balancesNewestFirst, lineEffect, netTrialBalance } from './balances';
import { SYSTEM_ACCOUNT_CODES, US_HOSPITALITY_CHART } from './chart';

const amounts = fc.array(
  fc.oneof(
    fc.record({ debitMinor: fc.integer({ min: 1, max: 1_000_000 }), creditMinor: fc.constant(0) }),
    fc.record({ debitMinor: fc.constant(0), creditMinor: fc.integer({ min: 1, max: 1_000_000 }) }),
  ),
  { maxLength: 40 },
);

describe('general ledger running balance', () => {
  it('walking back from the closing balance meets the forward running balance', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ACCOUNT_TYPES),
        fc.integer({ min: -5_000_000, max: 5_000_000 }),
        amounts,
        (type, opening, lines) => {
          // Forward: opening, then each line oldest first.
          const forward: number[] = [];
          let balance = opening;
          for (const line of lines) {
            balance += lineEffect(type, line);
            forward.push(balance);
          }
          const back = balancesNewestFirst(type, balance, [...lines].reverse());
          expect(back).toEqual(forward.reverse().map((b) => (b === 0 ? 0 : b)));
        },
      ),
    );
  });

  it('a debit raises an asset and lowers a liability', () => {
    expect(lineEffect('asset', { debitMinor: 500, creditMinor: 0 })).toBe(500);
    expect(lineEffect('liability', { debitMinor: 500, creditMinor: 0 })).toBe(-500);
    expect(lineEffect('revenue', { debitMinor: 0, creditMinor: 300 })).toBe(300);
  });
});

describe('netTrialBalance', () => {
  it('puts each balance in one column and balances whenever the totals do', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            debitMinor: fc.integer({ min: 0, max: 1_000_000 }),
            creditMinor: fc.integer({ min: 0, max: 1_000_000 }),
            type: fc.constantFrom(...ACCOUNT_TYPES),
          }),
          { maxLength: 20 },
        ),
        (raw) => {
          const totals = raw.map((r, i) => ({
            ...r,
            accountId: `a${i}`,
            code: String(1000 + i),
            name: `A${i}`,
          }));
          const tb = netTrialBalance(totals);
          for (const row of tb.rows) expect(row.debitMinor === 0).not.toBe(row.creditMinor === 0);
          const gross =
            totals.reduce((s, t) => s + t.debitMinor, 0) -
            totals.reduce((s, t) => s + t.creditMinor, 0);
          expect(tb.totalDebitMinor - tb.totalCreditMinor).toBe(gross);
          expect(tb.balanced).toBe(gross === 0);
        },
      ),
    );
  });
});

it('every system account is in the starter chart', () => {
  const codes = new Set(US_HOSPITALITY_CHART.map((a) => a.code));
  for (const code of SYSTEM_ACCOUNT_CODES) expect(codes.has(code)).toBe(true);
});
