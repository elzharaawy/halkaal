import { describe, expect, it } from 'vitest';
import {
  onlineCheckoutSchema,
  normalizePhone,
  onlineStatusLabel,
  phoneLabel,
} from './online-orders';

describe('online orders', () => {
  it('normalises phone numbers so one guest is one number however it is typed', () => {
    for (const typed of [
      '(212) 555-0100',
      '212.555.0100',
      '2125550100',
      '+1 212 555 0100',
      '1-212-555-0100',
    ])
      expect(normalizePhone(typed), typed).toBe('+12125550100');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    for (const bad of ['555-0100', 'call me', '+12', '12345678901234567', '212 555 0100 x2'])
      expect(normalizePhone(bad), bad).toBeNull();
    expect(phoneLabel('+12125550100')).toBe('(212) 555-0100');
    expect(phoneLabel('+442079460958')).toBe('+442079460958');
  });

  it('takes ids, quantities and contact details at checkout, never a price', () => {
    const base = {
      idempotencyKey: '0190a0b0-0000-7000-8000-000000000001',
      lines: [{ menuItemId: '0190a0b0-0000-7000-8000-000000000002', quantity: 1 }],
      pickupAt: '2026-12-23T18:00:00.000Z',
      name: 'Lucia',
      phone: '(212) 555-0100',
    };
    expect(onlineCheckoutSchema.safeParse(base).success).toBe(true);
    expect(onlineCheckoutSchema.safeParse({ ...base, totalMinor: 1 }).success).toBe(false);
    expect(
      onlineCheckoutSchema.safeParse({
        ...base,
        lines: [{ ...base.lines[0], unitPriceMinor: 1 }],
      }).success,
    ).toBe(false);
    expect(onlineCheckoutSchema.safeParse({ ...base, phone: 'nope' }).success).toBe(false);
    expect(onlineCheckoutSchema.safeParse({ ...base, name: '  ' }).success).toBe(false);
  });

  it('labels statuses', () => {
    expect(onlineStatusLabel({ status: 'pending', paid: false })).toBe('Waiting');
    expect(onlineStatusLabel({ status: 'accepted', paid: false })).toBe('Accepted');
    expect(onlineStatusLabel({ status: 'accepted', paid: true })).toBe('Paid');
  });
});
