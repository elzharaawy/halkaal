import type { HqSearch } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { dayHref, shortDay } from './dashboard';
import { navFor } from './nav';
import { asksApi, searchable, searchGroups, searchPrompt } from './search';

const everything = ['pos:use', 'menu:manage', 'inventory:view', 'customers:manage', 'finance:view'];
const here = { pathname: '/orders', search: '?range=7d&order=old' };
const modules = navFor({
  viewer: { permissions: everything, locationId: null },
  features: null,
  venueId: 'v1',
  counts: null,
});
const none = { rows: [], total: 0 };

describe("what somebody may look for in the top bar's search", () => {
  it('is said by the box', () => {
    expect(searchPrompt(searchable(everything, true))).toBe('Search orders, items, guests');
    expect(searchPrompt(searchable(['pos:use'], true))).toBe('Search orders');
    expect(searchPrompt(searchable(['finance:view'], true))).toBe('Search pages');
    // The menu builder is the whole business's.
    expect(searchable(['menu:manage'], false).items).toBe(false);
    expect(searchable(['menu:manage'], true).items).toBe(true);
  });

  it('asks the API from two letters, or for an order number', () => {
    const all = searchable(everything, true);
    expect(asksApi('t', all)).toBe(false);
    expect(asksApi('to', all)).toBe(true);
    expect(asksApi('7', all)).toBe(true);
    expect(asksApi('7', searchable(['inventory:view'], true))).toBe(false);
    expect(asksApi('tomato', searchable(['finance:view'], true))).toBe(false);
  });
});

describe('what it finds', () => {
  const found: HqSearch = {
    orders: {
      rows: [
        {
          id: 'o1',
          orderNumber: 12,
          tradingDay: '2026-12-17',
          locationName: 'Camden',
          type: 'dine_in',
          tableName: '7',
          status: 'paid',
          joined: false,
        },
        {
          id: 'o2',
          orderNumber: 12,
          tradingDay: '2026-12-16',
          locationName: 'Camden',
          type: 'takeaway',
          tableName: null,
          status: 'void',
          joined: true,
        },
      ],
      total: 9,
    },
    menuItems: {
      rows: [{ id: 'm1', name: 'Soup', categoryName: 'Starters', isActive: false }],
      total: 1,
    },
    stockItems: null,
    customers: { rows: [{ id: 'c1', name: 'Sarah', phoneEnd: '0181' }], total: 1 },
  };
  const groups = searchGroups({ modules, q: 'orders', found, here });

  it('puts the pages first and leaves out empty groups', () => {
    expect(groups.map((g) => g.label)).toEqual(['Pages', 'Orders', 'Menu items', 'Customers']);
    expect(searchGroups({ modules, q: 'zzz', found: null, here })).toEqual([]);
    const empty = { orders: none, menuItems: none, stockItems: none, customers: none };
    expect(searchGroups({ modules, q: 'zzz', found: empty, here })).toEqual([]);
  });

  it('opens a bill over the page HQ is on, the others on their own page', () => {
    const [, orders, menu, people] = groups;
    expect(orders!.more).toBe('First 2 of 9');
    expect(orders!.hits.map((h) => h.to)).toEqual([
      '/orders?range=7d&order=o1',
      '/orders?range=7d&order=o2',
    ]);
    expect(orders!.hits.map((h) => h.detail)).toEqual([
      'Thu, Dec 17 · Camden · Table 7 · Paid',
      'Wed, Dec 16 · Camden · Takeaway · Joined into another bill',
    ]);
    const [, takeaway] = found.orders!.rows;
    const delivery = {
      rows: [{ ...takeaway!, type: 'delivery' as const, joined: false }],
      total: 1,
    };
    const [only] = searchGroups({ modules, q: '12', found: { ...found, orders: delivery }, here });
    expect(only!.hits[0]!.detail).toBe('Wed, Dec 16 · Camden · Delivery · Cancelled');
    expect(menu!.hits[0]).toMatchObject({ to: '/menu?item=m1', detail: 'Starters · archived' });
    expect(people!.hits[0]).toMatchObject({
      to: '/customers/c1',
      detail: 'Phone ends in 0181',
    });
  });
});

describe("the top bar's day", () => {
  it("opens the dashboard: today's own page, or the custom range of one day", () => {
    expect(shortDay('2026-12-17')).toBe('Thu, Dec 17');
    expect(dayHref('2026-12-17', '2026-12-17')).toBe('/');
    expect(dayHref('2026-12-10', '2026-12-17')).toBe(
      '/?range=custom&from=2026-12-10&to=2026-12-10',
    );
  });
});
