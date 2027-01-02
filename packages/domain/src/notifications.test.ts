import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_KINDS,
  notificationAge,
  notificationCursor,
  notificationKindsFor,
  notificationQuerySchema,
  notificationText,
  offlineSpan,
  type Notification,
  type NotificationKind,
} from './notifications';

const one = (kind: NotificationKind, over: Partial<Notification> = {}): Notification => ({
  kind,
  id: '019b2a00-0001-7000-8000-000000000001',
  at: '2026-12-24T18:00:00.000Z',
  today: true,
  unread: true,
  businessId: '019b2a00-0001-7000-8000-000000000002',
  locationId: null,
  locationName: null,
  timezone: 'America/New_York',
  subject: null,
  subjectId: null,
  amountMinor: null,
  orderId: null,
  orderNumber: null,
  byName: null,
  outcome: null,
  data: {},
  ...over,
});

describe('who hears of what', () => {
  it('goes by permission; a request about the whole business needs all its locations', () => {
    const permissions = ['customers:write_off', 'credit:transfer', 'reports:read'];
    expect(notificationKindsFor({ permissions, locationId: null })).toEqual([
      'write_off',
      'credit_transfer',
      'refund',
    ]);
    expect(notificationKindsFor({ permissions, locationId: 'l1' })).toEqual(['refund']);
    expect(notificationKindsFor({ permissions: ['finance:view'], locationId: null })).toEqual([]);
  });
});

describe('what a notification says', () => {
  it('has a title and facts for every kind, and never "null" or "undefined"', () => {
    for (const kind of NOTIFICATION_KINDS) {
      const { title, summary } = notificationText(
        one(kind, {
          subject: 'X',
          amountMinor: 1_000,
          orderNumber: 3,
          byName: 'Sam',
          data: {
            pickupAt: '2026-12-24T19:00:00.000Z',
            lastSeenAt: '2026-12-24T17:50:00.000Z',
            items: 1,
            qtyMilli: 500,
            parMilli: 1_000,
            unit: 'g',
            offlineMs: 60_000,
            state: 'offline',
            failed: 0,
          },
        }),
      );
      expect(title).toMatch(/^[A-Z]/);
      expect(`${title} ${summary}`).not.toMatch(/null|undefined|NaN|Invalid/);
    }
  });
  it('tells times on the clock of its location, and how it ended', () => {
    const order = one('online_order', {
      amountMinor: 4_250,
      outcome: 'accepted',
      data: { pickupAt: '2026-12-24T19:15:00.000Z', items: 3 },
    });
    expect(notificationText(order).summary).toBe('$42.50 · 3 items · pickup 2:15 PM · accepted');
    expect(notificationText({ ...order, timezone: 'America/Los_Angeles' }).summary).toContain(
      'pickup 11:15 AM',
    );
  });
  it('says how long ago', () => {
    const n = one('refund');
    const at = Date.parse(n.at);
    expect(notificationAge(n, at + 5_000)).toBe('just now');
    expect(notificationAge(n, at + 59 * 60_000)).toBe('59 min ago');
    expect(notificationAge(n, at + 3 * 3_600_000)).toBe('1:00 PM');
    expect(notificationAge({ ...n, today: false }, at + 30 * 3_600_000)).toBe('Dec 24, 1:00 PM');
    expect([
      offlineSpan(0),
      offlineSpan(720_000),
      offlineSpan(3 * 3_600_000),
      offlineSpan(72 * 3_600_000),
    ]).toEqual(['1 min', '12 min', '3 h', '3 days']);
  });
});

describe('asking for a page', () => {
  it('takes only a place in the list the API gave', () => {
    const cursor = '2026-12-24T18:00:00.123456Z_019b2a00-0001-7000-8000-000000000001';
    expect(notificationQuerySchema.parse({ before: cursor }).before).toBe(cursor);
    expect(notificationCursor(cursor)).toEqual({
      at: '2026-12-24T18:00:00.123456Z',
      id: '019b2a00-0001-7000-8000-000000000001',
    });
    for (const before of ['yesterday', `${cursor}'`, '2026-12-24_x'])
      expect(notificationQuerySchema.safeParse({ before }).success).toBe(false);
  });
});
