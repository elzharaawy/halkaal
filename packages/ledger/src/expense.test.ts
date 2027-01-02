import { describe, expect, it } from 'vitest';
import { countedDrawerReversal, expenseEntry } from './expense';
import { post } from './post';
import type { Account } from './types';

const account = (id: string, type: Account['type']): Account => ({
  id,
  businessId: 'b',
  code: id,
  name: id,
  type,
  currency: 'USD',
  isActive: true,
});
const chart = [
  account('1000', 'asset'),
  account('1100', 'asset'),
  account('6100', 'expense'),
  account('6300', 'expense'),
];
const input = {
  orgId: 'o',
  businessId: 'b',
  locationId: 'l',
  entryDate: '2026-12-24',
  currency: 'USD' as const,
  expenseId: 'e1',
  amountMinor: 4_250,
  description: 'Mops',
  expenseAccountId: '6300',
  paidFromAccountId: '1000',
};

describe('expenses', () => {
  it('debits the category and credits what paid it', () => {
    const entry = post(expenseEntry(input), chart);
    expect(entry).toMatchObject({ sourceType: 'expense', sourceId: 'e1', totalMinor: 4_250 });
    expect(entry.lines.map((l) => [l.accountId, l.debitMinor, l.creditMinor])).toEqual([
      ['6300', 4_250, 0],
      ['1000', 0, 4_250],
    ]);
    for (const amountMinor of [0, -1, 1.5])
      expect(() => expenseEntry({ ...input, amountMinor })).toThrow('whole cents');
  });

  it('takes one back from cash over/short once its drawer was counted', () => {
    const entry = post(expenseEntry(input), chart);
    const back = post(
      countedDrawerReversal(entry, '2026-12-25', 'Undone', {
        cashAccountId: '1000',
        overShortAccountId: '6100',
      }),
      chart,
    );
    expect(back.reversesEntryId).toBe(entry.id);
    expect(back.lines.map((l) => [l.accountId, l.debitMinor, l.creditMinor])).toEqual([
      ['6300', 0, 4_250],
      ['6100', 4_250, 0],
    ]);
  });
});
