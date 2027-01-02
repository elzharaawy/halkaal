import type { PosCustomer } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { creditNeedsPin, staffRefusal } from './guest-credit';

const credit = { owedMinor: 7_000, limitMinor: 10_000, hold: null, mayBeOld: false };
const guest: PosCustomer = {
  id: 'g',
  name: 'Dana Whitfield',
  isCompany: false,
  phoneEnd: null,
  credit,
};
const marco = (
  more: Partial<NonNullable<PosCustomer['credit']>> = {},
  state: 'open' | 'off' | 'left' = 'open',
  shown = true,
): PosCustomer => ({
  ...guest,
  id: 's',
  name: 'Marco Rossi',
  membershipIds: ['m1', 'm2'],
  credit: { ...credit, ...more, staff: { state, shown } },
});
const waiter = { membershipId: 'w', canCredit: false };
const manager = { membershipId: 'a', canCredit: true };

describe('a bill on an account at the till', () => {
  it('asks a manager for every bill on a staff account, also a manager for their own', () => {
    expect(creditNeedsPin(marco(), 100, waiter)).toMatch(/manager approves every bill/);
    expect(creditNeedsPin(marco(), 100, manager)).toBeNull();
    // By either of their memberships.
    for (const membershipId of ['m1', 'm2'])
      expect(creditNeedsPin(marco(), 100, { membershipId, canCredit: true })).not.toBeNull();
    // A guest needs one over the limit only.
    expect(creditNeedsPin(guest, 100, waiter)).toBeNull();
    expect(creditNeedsPin(guest, 3_001, waiter)).toMatch(/over the \$100.00 limit/);
    expect(creditNeedsPin(guest, 3_001, manager)).toBeNull();
  });

  it('says when no PIN helps: off, left, on hold, over the limit; nothing it may not show', () => {
    expect(staffRefusal(marco(), 3_000)).toBeNull();
    expect(staffRefusal(marco(), 3_001)).toMatch(/over the \$100.00 limit/);
    expect(staffRefusal(marco({ hold: 'by_hand' }), 1)).toMatch(/on hold/);
    expect(staffRefusal(marco({}, 'off'), 1)).toMatch(/is off/);
    expect(staffRefusal(marco({}, 'left', false), 1)).toMatch(/no longer work/);
    expect(staffRefusal(marco({ owedMinor: 0, limitMinor: 0 }, 'open', false), 5_000)).toBeNull();
    expect(staffRefusal(guest, 1_000_000)).toBeNull();
  });
});
