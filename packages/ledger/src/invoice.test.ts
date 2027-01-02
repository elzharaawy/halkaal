import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { creditNoteEntry, invoiceEntry } from './invoice';
import { post } from './post';
import type { Account, JournalEntryDraft } from './types';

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
  account('1050', 'asset'),
  account('4020', 'revenue'),
  account('4000', 'revenue'),
  account('2100', 'liability'),
];
const base = {
  orgId: 'o',
  businessId: 'b',
  locationId: 'l',
  entryDate: '2027-01-14',
  currency: 'USD' as const,
  taxAccountId: '2100',
  owedAccountId: '1050',
  id: 'i1',
  number: 'INV-000014',
};
const lines = [
  { revenueAccountId: '4020', netMinor: 72_000, taxMinor: 6_390 },
  { revenueAccountId: '4020', netMinor: 25_000, taxMinor: 0 },
];
/** Debits less credits per account. */
const effect = (e: JournalEntryDraft) => {
  const by: Record<string, number> = {};
  for (const l of e.lines)
    by[l.accountId] = (by[l.accountId] ?? 0) + (l.debitMinor ?? 0) - (l.creditMinor ?? 0);
  return by;
};

describe('invoice entries', () => {
  it('an invoice is a sale put on the account, with its tax', () => {
    const e = invoiceEntry({ ...base, lines });
    expect(() => post(e, chart)).not.toThrow();
    expect(e).toMatchObject({ sourceType: 'invoice', sourceId: 'i1' });
    expect(e.description).toBe('Invoice INV-000014');
    expect(effect(e)).toEqual({ '1050': 103_390, '4020': -97_000, '2100': -6_390 });
  });

  it('a credit note is the mirror, with a source of its own', () => {
    const e = creditNoteEntry({
      ...base,
      id: 'c1',
      number: 'CN-000003',
      invoiceNumber: 'INV-000014',
      lines: [{ revenueAccountId: '4020', netMinor: 9_000, taxMinor: 799 }],
    });
    expect(() => post(e, chart)).not.toThrow();
    expect(e).toMatchObject({ sourceType: 'credit_note', sourceId: 'c1' });
    expect(e.description).toBe('Credit note CN-000003 for INV-000014');
    expect(effect(e)).toEqual({ '1050': -9_799, '4020': 9_000, '2100': 799 });
  });

  it('balances whatever is on it, and giving all of it back leaves nothing', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            revenueAccountId: fc.constantFrom('4020', '4000'),
            netMinor: fc.integer({ min: 1, max: 5_000_000 }),
            taxMinor: fc.integer({ min: 0, max: 500_000 }),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (any) => {
          const out = invoiceEntry({ ...base, lines: any });
          const back = creditNoteEntry({ ...base, id: 'c', lines: any, invoiceNumber: 'x' });
          expect(() => post(out, chart)).not.toThrow();
          expect(() => post(back, chart)).not.toThrow();
          const [a, b] = [effect(out), effect(back)];
          for (const id of Object.keys(a)) expect(a[id]! + (b[id] ?? 0)).toBe(0);
        },
      ),
    );
  });
});
