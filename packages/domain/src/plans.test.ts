import { describe, expect, it } from 'vitest';
import { accessOf, entitled, graceEndsAt, trialDaysLeft, type SubscriptionState } from './plans';

const day = (n: number) => new Date(Date.UTC(2027, 0, 1) + n * 86_400_000);
const pro = {
  key: 'pro' as const,
  features: ['relay', 'inventory', 'payroll', 'storefront'] as const,
  maxLocations: 5,
};
const core = { key: 'core' as const, features: [] as const, maxLocations: 2 };

describe('plans: access and entitlements', () => {
  it('a trial is full until it ends, then 14 days of grace, then read-only', () => {
    const sub: SubscriptionState = {
      planKey: 'pro',
      status: 'trialing',
      trialEndsAt: day(30),
      pastDueSince: null,
    };
    expect(accessOf(sub, day(0))).toBe('full');
    expect(trialDaysLeft(sub, day(0))).toBe(30);
    expect(accessOf(sub, day(30))).toBe('grace');
    expect(trialDaysLeft(sub, day(31))).toBe(0);
    expect(accessOf(sub, day(43))).toBe('grace');
    expect(accessOf(sub, day(44))).toBe('read_only');
    expect(graceEndsAt(sub)).toEqual(day(44));
  });

  it('past due is grace for 14 days from the failed payment, then read-only; cancelled is read-only', () => {
    const sub: SubscriptionState = {
      planKey: 'core',
      status: 'past_due',
      trialEndsAt: null,
      pastDueSince: day(10),
    };
    expect(accessOf(sub, day(23))).toBe('grace');
    expect(accessOf(sub, day(24))).toBe('read_only');
    expect(accessOf({ ...sub, status: 'cancelled' }, day(0))).toBe('read_only');
    expect(accessOf({ ...sub, status: 'active', pastDueSince: null }, day(99))).toBe('full');
  });

  it('a plan kept by hand is full until its paid-until date, then grace for 14 days, then read-only', () => {
    const sub: SubscriptionState = {
      planKey: 'pro',
      status: 'active',
      trialEndsAt: day(-30),
      pastDueSince: null,
      paidUntil: day(31),
    };
    expect(accessOf(sub, day(30))).toBe('full');
    expect(graceEndsAt(sub)).toEqual(day(45));
    expect(accessOf(sub, day(31))).toBe('grace');
    expect(accessOf(sub, day(44))).toBe('grace');
    expect(accessOf(sub, day(45))).toBe('read_only');
    expect(entitled(sub, pro, 'storefront', day(45))).toBe(false);
    // Extended: full again.
    expect(accessOf({ ...sub, paidUntil: day(62) }, day(45))).toBe('full');
    expect(accessOf({ ...sub, status: 'cancelled' }, day(0))).toBe('read_only');
  });

  it('features follow the plan, and read-only allows none', () => {
    const active: SubscriptionState = {
      planKey: 'pro',
      status: 'active',
      trialEndsAt: null,
      pastDueSince: null,
    };
    expect(entitled(active, pro, 'relay', day(0))).toBe(true);
    expect(entitled({ ...active, planKey: 'core' }, core, 'relay', day(0))).toBe(false);
    expect(entitled({ ...active, status: 'cancelled' }, pro, 'relay', day(0))).toBe(false);
    const grace: SubscriptionState = { ...active, status: 'past_due', pastDueSince: day(0) };
    expect(entitled(grace, pro, 'payroll', day(5))).toBe(true);
  });
});
