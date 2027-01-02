import { describe, expect, it } from 'vitest';
import {
  creditTransferEntry,
  guestCreditPaymentEntry,
  guestCreditPayoutEntry,
  guestCreditWriteOffEntry,
} from './guest-credit';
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
const chart = [account('1050', 'asset'), account('1100', 'asset'), account('6600', 'expense')];
const base = {
  orgId: 'o',
  businessId: 'b',
  locationId: 'l',
  entryDate: '2026-12-24',
  currency: 'USD' as const,
  id: 'p1',
  amountMinor: 2_613,
  owedAccountId: '1050',
};

describe('guest credit entries', () => {
  it('a payment only moves money: no sale and no tax', () => {
    const e = guestCreditPaymentEntry({ ...base, paidIntoAccountId: '1100' });
    expect(() => post(e, chart)).not.toThrow();
    expect(e).toMatchObject({
      sourceType: 'guest_credit_payment',
      lines: [
        { accountId: '1100', debitMinor: 2_613 },
        { accountId: '1050', creditMinor: 2_613 },
      ],
    });
  });

  it('a write-off is an expense', () => {
    const e = guestCreditWriteOffEntry({ ...base, locationId: null, expenseAccountId: '6600' });
    expect(() => post(e, chart)).not.toThrow();
    expect(e.lines).toEqual([
      { accountId: '6600', debitMinor: 2_613 },
      { accountId: '1050', creditMinor: 2_613 },
    ]);
  });

  it('credit paid back is a payment the other way round', () => {
    const e = guestCreditPayoutEntry({ ...base, paidFromAccountId: '1100' });
    expect(() => post(e, chart)).not.toThrow();
    expect(e).toMatchObject({
      sourceType: 'guest_credit_payout',
      lines: [
        { accountId: '1050', debitMinor: 2_613 },
        { accountId: '1100', creditMinor: 2_613 },
      ],
    });
  });

  it('a debt moved to another account changes nothing on the account it is on', () => {
    const e = creditTransferEntry({ ...base, locationId: null });
    expect(() => post(e, chart)).not.toThrow();
    expect(e).toMatchObject({
      sourceType: 'credit_transfer',
      description: 'Debt moved between two accounts',
      lines: [
        { accountId: '1050', debitMinor: 2_613 },
        { accountId: '1050', creditMinor: 2_613 },
      ],
    });
  });

  it('refuses nothing, less than nothing and parts of a cent', () => {
    for (const amountMinor of [0, -1, 1.5])
      expect(() =>
        guestCreditPaymentEntry({ ...base, amountMinor, paidIntoAccountId: '1100' }),
      ).toThrow('whole cents');
  });
});
