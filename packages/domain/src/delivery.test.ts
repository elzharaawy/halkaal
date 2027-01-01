import { describe, expect, it } from 'vitest';
import {
  alertPlace,
  createOrderSchema,
  deliveryInputSchema,
  guestFirstName,
  orderPlace,
  typedPhoneLabel,
  withoutContact,
  withoutGuest,
} from './index';

const to = { name: 'Lucia Rossi', phone: '212 555 0100', address: '5 Bank Street\n2nd floor' };

describe('delivery details', () => {
  it('need a name, a phone number and an address', () => {
    expect(deliveryInputSchema.parse({ ...to, name: '  Lucia Rossi ' })).toEqual(to);
    const says = (over: object) =>
      deliveryInputSchema.safeParse({ ...to, ...over }).error?.issues[0]?.message;
    expect(says({ name: ' ' })).toBe('Type a name');
    expect(says({ phone: '' })).toBe('Type a phone number');
    expect(says({ phone: '555' })).toBe('That phone number is too short');
    expect(says({ phone: 'call Lucia 5550100' })).toMatch(/Use digits/);
    expect(says({ address: '\n' })).toBe('Type an address');
    expect(says({ address: 'x'.repeat(201) })).toBeTruthy();
  });

  it('an order is opened as a delivery only in one go, with them', () => {
    const body = { locationId: '019b2a00-0000-7000-8000-000000000001', covers: 1 };
    expect(createOrderSchema.safeParse({ ...body, type: 'takeaway' }).success).toBe(true);
    expect(createOrderSchema.safeParse({ ...body, type: 'delivery' }).success).toBe(false);
  });

  it('lists carry the name only, the kitchen the first name only', () => {
    expect(withoutContact({ id: 'o', delivery: to })).toEqual({
      id: 'o',
      delivery: { name: 'Lucia Rossi', phone: '', address: '' },
    });
    const takeaway = { id: 'o', delivery: null };
    expect(withoutContact(takeaway)).toBe(takeaway);
    expect(guestFirstName(' Lucia Rossi ')).toBe('Lucia');
    expect(typedPhoneLabel('212 555 0100')).toBe('(212) 555-0100');
    expect(typedPhoneLabel('555 0100')).toBe('555 0100');
  });

  it('are taken off an order with its notes, and nothing else', () => {
    const order = {
      totalMinor: 900,
      note: 'Ring twice, Lucia',
      delivery: to,
      lines: [{ id: 'a', quantity: 2, note: 'for Lucia' }],
    };
    expect(withoutGuest(order)).toEqual({
      totalMinor: 900,
      note: null,
      delivery: null,
      lines: [{ id: 'a', quantity: 2, note: null }],
    });
  });
});

describe('where an order is for', () => {
  it('names the table, a takeaway or a delivery; an older Relay names no type', () => {
    expect(orderPlace({ type: 'dine_in', tableName: '5' })).toBe('Table 5');
    expect(orderPlace({ type: 'takeaway', tableName: null })).toBe('Takeaway');
    expect(orderPlace({ type: 'delivery', tableName: null })).toBe('Delivery');
    expect(orderPlace({ tableName: null })).toBe('Takeaway');
    const alert = { kind: 'comp', tableName: null, orderNumber: 12 } as const;
    expect(alertPlace({ ...alert, orderType: 'delivery' })).toBe('delivery #12');
    expect(alertPlace(alert)).toBe('takeaway #12');
  });
});
