import type { PaymentCheckState } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { billCheck } from './cashier';

const paid = (status: PaymentCheckState['status'] | null) => ({
  check: status && { status, checks: [] },
});

describe('what a bill says about the check of its payments', () => {
  it('a problem first, then one that waits; confirmed or not asked for says nothing', () => {
    expect(billCheck([paid('to_check'), paid('problem')])?.status).toBe('problem');
    expect(billCheck([paid('confirmed'), paid('to_check')])?.status).toBe('to_check');
    expect(billCheck([paid('confirmed'), paid(null), {}])).toBeNull();
    expect(billCheck([])).toBeNull();
  });
});
