import {
  HQ_PAGES,
  NOTIFICATION_KINDS,
  type Notification,
  type NotificationKind,
} from '@tably/domain';
import { matchRoutes, type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import routes from '../routes';
import { byDay, notificationLine, openingOf, readUntil, unreadLabel } from './notifications';

const LOCATIONS = [
  { id: 'l1', businessId: 'b1', kind: 'venue' as const },
  { id: 'l2', businessId: 'b1', kind: 'venue' as const },
  { id: 'l3', businessId: 'b2', kind: 'venue' as const },
];
const everything = {
  permissions: [...new Set(HQ_PAGES.flatMap((p): readonly string[] => p.permissions))],
  locationId: null,
};
const one = (kind: NotificationKind, over: Partial<Notification> = {}): Notification => ({
  kind,
  id: 'n1',
  at: '2026-12-24T18:00:00.000Z',
  today: true,
  unread: true,
  businessId: 'b1',
  locationId: 'l2',
  locationName: 'Second Venue',
  timezone: 'America/Los_Angeles',
  subject: 'Flour',
  subjectId: 's1',
  amountMinor: 1_100,
  orderId: 'o1',
  orderNumber: 7,
  byName: 'Sam',
  outcome: null,
  data: {},
  ...over,
});

describe('a click on a notification', () => {
  it('opens a page of HQ for every kind', () => {
    for (const kind of NOTIFICATION_KINDS) {
      const { to } = openingOf(one(kind), everything, LOCATIONS, 'l1');
      expect(to).not.toBe('/notifications');
      expect(matchRoutes(routes as unknown as RouteObject[], to.split('?')[0]!), to).not.toBeNull();
    }
  });

  it('sets HQ to the location only when the page would show another one', () => {
    const at = (n: Notification, saved: string | null) =>
      openingOf(n, everything, LOCATIONS, saved).locationId;
    expect(at(one('online_order'), 'l2')).toBeNull();
    expect(at(one('online_order'), 'l1')).toBe('l2');
    // "All locations": such a page shows the first one.
    expect(at(one('online_order'), null)).toBe('l2');
    expect(at(one('online_order', { locationId: 'l1' }), null)).toBeNull();
    // Every device is on one page.
    expect(at(one('device_offline'), 'l1')).toBeNull();
    // A request is the business's: any of its locations will do.
    const asked = { locationId: null, locationName: null };
    expect(at(one('write_off', asked), 'l2')).toBeNull();
    expect(at(one('write_off', asked), 'l3')).toBe('l1');
    expect(at(one('write_off', { ...asked, businessId: 'b2' }), null)).toBe('l3');
  });

  it('goes back to the list for somebody who may not open the page', () => {
    const viewer = { permissions: ['orders:void'], locationId: 'l1' };
    expect(openingOf(one('refund'), viewer, LOCATIONS, 'l1').to).toBe('/notifications');
    expect(openingOf(one('pin_refused'), viewer, LOCATIONS, 'l2').to).toBe(
      '/orders/audit?order=o1',
    );
    expect(openingOf(one('pin_refused', { orderId: null }), viewer, LOCATIONS, 'l2').to).toBe(
      '/orders/audit',
    );
  });
});

describe('a row', () => {
  const now = Date.parse('2026-12-24T18:02:30.000Z');
  it('says the facts, where when there are several places, and when', () => {
    expect(notificationLine(one('refund'), now, 1)).toBe(
      '$11.00 back on order #7 · by Sam · 2 min ago',
    );
    expect(notificationLine(one('refund'), now, 2)).toBe(
      '$11.00 back on order #7 · by Sam · Second Venue · 2 min ago',
    );
  });
  it('marks as read what is on the page, also a row a moment ahead of the API’s clock', () => {
    const now = '2026-12-24T18:00:00.500Z';
    const row = (at: string) => one('refund', { at });
    expect(readUntil({ now, rows: [] })).toBe(now);
    expect(readUntil({ now, rows: [row('2026-12-24T17:00:00.000Z')] })).toBe(now);
    const ahead = '2026-12-24T18:00:00.900Z';
    expect(readUntil({ now, rows: [row(ahead), row('2026-12-24T17:00:00.000Z')] })).toBe(ahead);
  });
  it('groups by day and leaves an empty day out; the count stops', () => {
    expect(byDay([one('refund')]).map((g) => g.label)).toEqual(['Today']);
    expect(byDay([one('refund'), one('refund', { today: false })]).map((g) => g.label)).toEqual([
      'Today',
      'Earlier',
    ]);
    expect([unreadLabel(99), unreadLabel(100)]).toEqual(['99', '99+']);
  });
});
