import { HQ_PAGES, hqPage, type HqPageKey, type PageViewer } from '@tably/domain';
import { matchRoutes, type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import routes from '../routes';
import { currentPage, NAV, navFor, pagesOf, searchPages, type NavInput } from './nav';
import { isRefused, viewerOf } from './page-access.server';

const everything: PageViewer = {
  permissions: [...new Set(HQ_PAGES.flatMap((p): readonly string[] => p.permissions))],
  locationId: null,
};
const nav = (over: Partial<NavInput> = {}) =>
  navFor({
    viewer: everything,
    features: ['relay', 'inventory', 'payroll', 'storefront'],
    venueId: 'v1',
    counts: null,
    ...over,
  });
const page = (key: HqPageKey, over?: Partial<NavInput>) =>
  nav(over)
    .flatMap(pagesOf)
    .find((p) => p.key === key);
const labels = (viewer: Partial<PageViewer>) =>
  nav({ viewer: { ...everything, ...viewer } })
    .flatMap(pagesOf)
    .map((p) => p.key);

describe('the sidebar', () => {
  it('lists every page once, at most three levels deep, and only addresses that exist', () => {
    const listed = NAV.flatMap((m) => m.items).flatMap((i) =>
      typeof i === 'string' ? [i] : i.pages,
    );
    expect([...listed].sort()).toEqual(HQ_PAGES.map((p) => p.key).sort());
    for (const p of nav().flatMap(pagesOf)) {
      const found = matchRoutes(routes as unknown as RouteObject[], p.to)?.at(-1);
      expect(found, p.to).toBeDefined();
      // The page itself, not a detail route that happens to match (/inventory/:id).
      const pattern = found!.route.index ? '/' : `/${found!.route.path}`;
      expect(pattern).toBe(hqPage(p.key).path);
    }
  });

  it('hides what a role cannot use, and groups left with nothing', () => {
    expect(labels({ permissions: ['pos:use'] })).toEqual([
      'overview',
      'notifications',
      'live-floor',
      'online-orders',
      'kitchen-orders',
      'kitchen-display',
      'kitchen-stations',
      'leave',
      'plan',
      'profile',
    ]);
    expect(labels({ permissions: ['finance:view'] })).toContain('journal');
    // A manager of one location: the menu, finance and the storefront need the whole business.
    const local = labels({ locationId: 'v1' });
    expect(local).toContain('stock-items');
    expect(local).toEqual(expect.arrayContaining(['tables', 'item-availability']));
    for (const k of ['menu-items', 'journal', 'payroll', 'storefront'])
      expect(local).not.toContain(k);
    expect(page('storefront', { venueId: null })).toBeUndefined();
    // Typing the second currency's rate opens Taxes & currency for its part, also from one location; the rest of Settings stays shut.
    const rate = labels({ permissions: ['currency:rate'], locationId: 'v1' });
    expect(rate).toContain('settings');
    for (const k of ['receipts', 'invoice-settings', 'locations']) expect(rate).not.toContain(k);
    expect(labels({ permissions: ['business:manage'], locationId: 'v1' })).not.toContain(
      'settings',
    );
  });

  it('locks what the plan leaves out; the page itself shows how to upgrade', () => {
    const core = { features: ['relay'] as const };
    expect(page('stock-items', core)).toMatchObject({ locked: true, to: '/inventory' });
    expect(page('relay-pair', core)).toMatchObject({ locked: false, to: '/devices/relay' });
    expect(page('report-sales', core)?.locked).toBe(false);
    // The plan could not be read: nothing is locked by mistake.
    expect(page('stock-items', { features: null })?.locked).toBe(false);
    // Guests already waiting stay reachable.
    const counts = {
      lowStock: 4,
      ordersToReview: 1,
      offlineDevices: 0,
      creditOverLimit: 0,
      writeOffsWaiting: 0,
      transfersWaiting: 0,
      quotationsToInvoice: 0,
      oldRates: 0,
      notifications: 0,
    };
    expect(page('online-orders', core)?.locked).toBe(true);
    expect(page('online-orders', { ...core, counts })).toMatchObject({
      locked: false,
      count: { n: 1 },
    });
    expect(page('stock-items', { ...core, counts })).toMatchObject({ locked: true, count: null });
  });

  it('puts the counts on their pages and leaves zero out', () => {
    const counts = {
      lowStock: 3,
      ordersToReview: 0,
      offlineDevices: 2,
      creditOverLimit: 1,
      writeOffsWaiting: 2,
      transfersWaiting: 1,
      quotationsToInvoice: 3,
      oldRates: 1,
      notifications: 0,
    };
    expect(page('settings', { counts })?.count).toMatchObject({ n: 1, unit: 'old rate' });
    expect(page('stock-items', { counts })?.count).toEqual({ n: 3, unit: 'low', show: true });
    expect(page('devices', { counts })?.count?.n).toBe(2);
    expect(page('online-orders', { counts })?.count).toBeNull();
    expect(page('guest-credit', { counts })?.count?.n).toBe(1);
    expect(page('quotations', { counts })?.count).toMatchObject({ n: 3, unit: 'to invoice' });
    expect(page('report-write-offs', { counts })?.count).toMatchObject({ n: 2, unit: 'waiting' });
    expect(page('report-credit-transfers', { counts })?.count).toMatchObject({ n: 1 });
  });

  it('finds the current page, also from its detail screens', () => {
    const cases: [string, HqPageKey | null][] = [
      ['/', 'overview'],
      ['/inventory', 'stock-items'],
      ['/inventory/019b2a00', 'stock-items'],
      ['/inventory/counts/019b2a00', 'stock-counts'],
      ['/purchasing/019b2a00/receive', 'purchase-orders'],
      ['/recipes/menu/019b2a00', 'menu-items'],
      ['/recipes/changes', 'recipe-changes'],
      ['/orders', 'orders'],
      ['/orders/audit', 'order-audit'],
      ['/inventory/transfers', 'stock-transfers'],
      ['/reports/items-without-cost', 'report-no-cost'],
      ['/finance/manual/019b2a00', 'journal'],
      ['/finance/bank/match', 'bank-match'],
      ['/reports/sales/items', 'report-sales-items'],
      ['/staff/019b2a00/pay', 'staff'],
      ['/staff/roles', 'roles'],
      ['/staff/credit/019b2a00', 'staff-credit'],
      ['/reports/credit-transfers', 'report-credit-transfers'],
      ['/customers/019b2a00/merge', 'customers'],
      ['/customers/segments/019b2a00', 'customer-segments'],
      ['/locations', 'locations'],
      ['/locations/019b2a00/storefront', 'storefront'],
      ['/settings', 'settings'],
      // Its own page once: old links lead to the part of the page.
      ['/settings/second-currency', 'settings'],
      ['/settings/plan', 'plan'],
      ['/settings/profile', 'profile'],
      ['/menu/availability', 'item-availability'],
      ['/nowhere', null],
    ];
    for (const [path, key] of cases) expect(currentPage(path), path).toBe(key);
  });

  it('searches names, places and other words', () => {
    const find = (q: string) => searchPages(nav(), q).map((p) => p.key);
    expect(find('jour')).toEqual(['journal']);
    expect(find('schedule')).toEqual(['rota']);
    expect(find('sold out')).toEqual(['item-availability', 'kitchen-stations']);
    expect(find('kds')).toEqual(['kitchen-display']);
    expect(find('password')).toEqual(['profile']);
    for (const q of ['somali', 'exchange rate', 'second currency', 'tax id', 'company'])
      expect(find(q), q).toEqual(['settings']);
    expect(find('sales')[0]).toBe('report-sales');
    expect(find('finance tax')).toEqual(['sales-tax', 'bank', 'bank-match', 'tips']);
    expect(find('zzz')).toEqual([]);
    expect(find('  ')).toEqual([]);
  });
});

describe('opening an address by hand', () => {
  const staff: PageViewer = { permissions: ['pos:use'], locationId: null };
  it('is refused for a page the role cannot use, however it is written', () => {
    for (const path of [
      '/settings',
      '/settings/',
      '/SETTINGS',
      '/%73ettings',
      '/locations',
      '/menu',
    ])
      expect(isRefused(path, staff), path).toBe(true);
    expect(isRefused('/locations/019b2a00/storefront', staff)).toBe(true);
    for (const path of ['/', '/online-orders', '/leave', '/settings/plan', '/logout', '/switch'])
      expect(isRefused(path, staff), path).toBe(false);
    for (const p of HQ_PAGES) expect(isRefused(p.path, everything), p.path).toBe(false);
  });

  it('reads who is asking from the access token', () => {
    const payload = Buffer.from(JSON.stringify({ perms: ['pos:use'], lid: 'l1' })).toString(
      'base64url',
    );
    expect(viewerOf(`h.${payload}.s`)).toEqual({ permissions: ['pos:use'], locationId: 'l1' });
  });
});
