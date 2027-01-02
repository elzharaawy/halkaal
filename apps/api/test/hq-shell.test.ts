import { schema } from '@tably/db/pg';
import {
  canOpenPage,
  canOpenReport,
  HQ_PAGES,
  REPORTS,
  type Device,
  type HqPageKey,
  type NavCounts,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

// HQ's sidebar: the page list decides what each role sees, and this checks the server agrees. Every page's own data is
// asked for as every role: a page the sidebar hides must be refused (403), a page it shows must answer. Then the live
// counts and the starred pages.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let otherLocation: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';

const get = (token: string, url: string) =>
  ctx.app.inject({ url: `/api/v1${url}`, headers: bearer(token) });

/** The people HQ is drawn for: every role, and a manager limited to one location. */
const PEOPLE = [
  { name: 'manager', roleKey: 'manager', locationId: null },
  { name: 'location manager', roleKey: 'manager', locationId: loc },
  { name: 'staff', roleKey: 'staff', locationId: null },
  { name: 'bookkeeper', roleKey: 'bookkeeper', locationId: null },
  { name: 'payroll admin', roleKey: 'payroll_admin', locationId: null },
] as const;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  ctx = await createTestApp();
  await resetDatabase();
  owner = tokens.owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const made = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/locations',
    headers: bearer(owner),
    payload: { businessId: biz, name: 'Second Venue', timezone: 'America/New_York' },
  });
  expect(made.statusCode, made.body).toBe(201);
  otherLocation = made.json().id;
  for (const p of PEOPLE) {
    const email = `${p.name.replace(' ', '-')}@alpha.test`;
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: bearer(owner),
      payload: {
        displayName: p.name,
        roleKey: p.roleKey,
        email,
        password: PASSWORD,
        ...(p.locationId ? { locationId: p.locationId } : {}),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    tokens[p.name] = await loginAs(ctx.app, email, PASSWORD);
  }
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const days = 'from=2026-12-01&to=2026-12-07';
/** What each page's loader asks the API for. Null: the page shows nothing the API keeps from a signed-in member. */
const DATA: Record<HqPageKey, string[] | null> = {
  overview: null,
  notifications: ['/me/notifications'],
  'online-orders': [`/locations/${loc}/online-orders`],
  'live-floor': [`/locations/${loc}/live-floor`],
  'live-shifts': [`/businesses/${biz}/live-shifts?${days}`],
  orders: [`/businesses/${biz}/orders?${days}`],
  'order-audit': [`/businesses/${biz}/order-audit`],
  tables: [`/locations/${loc}/tables`],
  customers: [`/businesses/${biz}/customers`],
  invoices: [`/businesses/${biz}/invoices?${days}`],
  quotations: [`/businesses/${biz}/quotations`],
  'customer-segments': [`/businesses/${biz}/customer-segments`],
  roles: ['/roles'],
  'guest-credit': [`/businesses/${biz}/guest-credit`],
  'qr-codes': [`/locations/${loc}/storefront`, `/locations/${loc}/tables`],
  'item-availability': [`/locations/${loc}/item-availability`],
  'kitchen-orders': [`/locations/${loc}/kitchen-board`],
  'kitchen-display': [`/locations/${loc}/kitchen-board`],
  'kitchen-stations': [`/locations/${loc}/kitchen-board`],
  'menu-items': [`/businesses/${biz}/menu`],
  'menu-bulk': [`/businesses/${biz}/menu`],
  'menu-modifiers': [`/businesses/${biz}/menu`],
  discounts: [`/businesses/${biz}/discounts`],
  'menu-setup': [`/businesses/${biz}/menu`],
  'stock-items': [
    `/businesses/${biz}/stock-items`,
    `/businesses/${biz}/suppliers`,
    `/locations/${loc}/stock-levels`,
    `/locations/${loc}/stock-reconciliation`,
  ],
  'inventory-dashboard': [`/locations/${loc}/inventory-dashboard`],
  'invoice-settings': [`/businesses/${biz}/invoice-settings`],
  'inventory-method': [`/businesses/${biz}/inventory-method`],
  'inventory-closing': [`/locations/${loc}/closings`],
  'stock-categories': [`/businesses/${biz}/stock-categories`],
  'stock-places': [`/locations/${loc}/storage-places`],
  'stock-counts': [`/businesses/${biz}/stock-items`, `/locations/${loc}/stock-counts`],
  'stock-waste': [`/locations/${loc}/stock-waste`],
  'stock-transfers': [`/businesses/${biz}/stock-transfers?${days}`],
  'recipe-changes': [`/businesses/${biz}/recipe-changes`],
  'stock-attention': [`/locations/${loc}/stock-attention`, `/locations/${loc}/deduction-runs`],
  'purchase-orders': [`/locations/${loc}/purchase-orders`, `/locations/${loc}/supplier-bills`],
  suppliers: [`/businesses/${biz}/suppliers`, `/businesses/${biz}/supplier-balances`],
  'supplier-bills': [`/locations/${loc}/supplier-bills`],
  reports: null,
  'report-sales': [`/businesses/${biz}/sales-summary?${days}`],
  'report-sales-items': [`/businesses/${biz}/sales-items?${days}`],
  'report-sales-staff': [`/businesses/${biz}/sales-staff?${days}`],
  'report-sales-sections': [`/businesses/${biz}/sales-sections?${days}`],
  'report-sales-modifiers': [`/businesses/${biz}/sales-modifiers?${days}`],
  'report-purchasing': [`/businesses/${biz}/purchasing-spend?${days}`],
  'report-no-cost': [`/locations/${loc}/items-without-cost`],
  'report-payments': [`/businesses/${biz}/payments?${days}`],
  'report-covers': [`/businesses/${biz}/covers?${days}`],
  'report-kitchen': [`/businesses/${biz}/kitchen-times?${days}`],
  'report-table-orders': [`/businesses/${biz}/table-orders-report?${days}`],
  'report-complimentary': [`/businesses/${biz}/complimentary?${days}`],
  'report-discounts': [`/businesses/${biz}/discounts-given?${days}`],
  'report-voids': [`/businesses/${biz}/voids-refunds?${days}`],
  'report-reprints': [`/businesses/${biz}/kitchen-reprints?${days}`],
  'report-write-offs': [`/businesses/${biz}/write-offs?${days}`],
  'staff-credit': [`/businesses/${biz}/staff-credit`],
  'report-staff-credit': [`/businesses/${biz}/staff-credit-report?${days}`],
  'report-credit-transfers': [`/businesses/${biz}/credit-transfers?${days}`],
  'report-customer-ledger': [`/businesses/${biz}/customer-ledger?${days}`],
  'report-supplier-aging': [
    `/businesses/${biz}/supplier-aging`,
    `/businesses/${biz}/supplier-payments?${days}`,
  ],
  'report-inventory': [`/locations/${loc}/inventory-report?range=7d`],
  'report-labour': [`/businesses/${biz}/labour-report?${days}`],
  expenses: [`/businesses/${biz}/expenses?${days}`],
  accounts: [`/businesses/${biz}/accounts`],
  journal: [`/businesses/${biz}/journal?${days}`, `/businesses/${biz}/manual-entries`],
  'general-ledger': [`/businesses/${biz}/accounts`],
  'trial-balance': [`/businesses/${biz}/trial-balance?asOf=2026-12-07`],
  'profit-loss': [`/businesses/${biz}/profit-loss?${days}`],
  'balance-sheet': [`/businesses/${biz}/balance-sheet?asOf=2026-12-07`],
  'fixed-assets': [`/businesses/${biz}/fixed-assets`],
  'cash-flow': [`/businesses/${biz}/cash-flow?from=2026-12-01&to=2026-12-07`],
  transfer: [`/businesses/${biz}/transfer-balances`],
  bank: [`/businesses/${biz}/bank`],
  'bank-match': [`/businesses/${biz}/bank-match`],
  'sales-tax': [`/businesses/${biz}/sales-tax?month=2026-11`],
  tips: [`/locations/${loc}/tips`],
  'month-end': [`/businesses/${biz}/month-end?month=2026-11`],
  staff: ['/staff', '/staff/overview', `/staff/${ORG_A.ids.staffMembership}`],
  'job-roles': [`/businesses/${biz}/job-roles`],
  rota: [`/locations/${loc}/rota`],
  timesheets: [`/locations/${loc}/timesheets`],
  leave: null,
  payroll: [`/businesses/${biz}/payroll`],
  devices: ['/devices', '/sync-quarantine'],
  printers: ['/printers'],
  'relay-sync': ['/sync-quarantine', '/audit-log'],
  'relay-updates': ['/relay-rollout'],
  'relay-pair': ['/devices', `/locations/${loc}/relay`],
  // The part that opens it for more people than the rest; taxes and the business: "each part of Taxes & currency" below.
  settings: [`/businesses/${biz}/second-currency`],
  receipts: [`/locations/${loc}/receipt-settings`],
  locations: null,
  storefront: [`/locations/${loc}/storefront`],
  'waiters-bills': null,
  'labour-rules': [`/locations/${loc}/labour-settings`],
  plan: null,
  profile: null,
};

describe('the pages of HQ: what the sidebar hides, the server refuses', () => {
  for (const name of ['owner', ...PEOPLE.map((p) => p.name)])
    it(`as ${name}`, async () => {
      const token = tokens[name]!;
      const { membership } = (await get(token, '/me')).json();
      const wrong: string[] = [];
      let shown = 0;
      for (const page of HQ_PAGES) {
        const open = canOpenPage(page, membership);
        if (open) shown++;
        const statuses: number[] = [];
        for (const url of DATA[page.key] ?? []) statuses.push((await get(token, url)).statusCode);
        const agrees = open
          ? statuses.every((s) => s === 200)
          : statuses.length === 0 || statuses.includes(403);
        if (!agrees) wrong.push(`${page.key}: ${open ? 'shown' : 'hidden'}, API ${statuses}`);
      }
      expect(wrong).toEqual([]);
      expect(shown).toBeGreaterThan(2);
      if (name === 'owner') expect(shown).toBe(HQ_PAGES.length);
    });

  it('the report hub shows a card only to those its page opens for', async () => {
    const cards = async (name: string) => {
      const { membership } = (await get(tokens[name]!, '/me')).json();
      return REPORTS.filter((r) => canOpenReport(r.key, membership)).map((r) => r.section);
    };
    const finance = async (name: string) => {
      const { membership } = (await get(tokens[name]!, '/me')).json();
      return REPORTS.filter((r) => r.section === 'finance' && canOpenReport(r.key, membership)).map(
        (r) => r.key,
      );
    };
    expect((await cards('owner')).length).toBe(REPORTS.length);
    // Who owes what, not the books; the customer ledger is the whole business's.
    expect(await finance('manager')).toEqual(['customer-ledger', 'supplier-aging']);
    expect(await finance('location manager')).toEqual(['supplier-aging']);
    expect(await cards('manager')).toContain('inventory');
    const books = await cards('bookkeeper');
    expect(books.filter((s) => s === 'finance')).toHaveLength(9);
    expect(await finance('bookkeeper')).toEqual(
      expect.arrayContaining(['cash-flow', 'write-offs', 'staff-credit', 'credit-transfers']),
    );
    expect(books).not.toContain('inventory');
  });

  it('settings and locations: anyone may read the names HQ needs, only their managers may change them', async () => {
    for (const [name, token] of Object.entries(tokens)) {
      const { membership } = (await get(token, '/me')).json();
      const change = (method: 'PATCH' | 'POST', url: string) =>
        ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: {} });
      const page = (key: HqPageKey) =>
        canOpenPage(
          HQ_PAGES.find((p) => p.key === key)!,
          membership,
        );
      // An empty body: 400 once past the permission check, so nothing changes.
      const manages = membership.permissions.includes('business:manage') && !membership.locationId;
      if (!page('settings') || !manages)
        expect((await change('PATCH', `/businesses/${biz}`)).statusCode, name).toBe(403);
      expect(page('waiters-bills'), name).toBe(page('locations'));
      if (!page('locations'))
        expect((await change('PATCH', `/locations/${loc}`)).statusCode, name).toBe(403);
    }
  });
});

describe('each part of Taxes & currency', () => {
  const change = (token: string, method: 'PATCH' | 'PUT', url: string, payload: object) =>
    ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload });
  /** Somebody with a role that may do these things only. */
  const person = async (name: string, permissions: string[], locationId: string | null) => {
    const email = `${name}@alpha.test`;
    const post = async (url: string, payload: object) => {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1${url}`,
        headers: bearer(owner),
        payload,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json();
    };
    const role = await post('/roles', { name, permissions, copyOf: 'staff' });
    await post('/staff', {
      displayName: name,
      roleKey: role.key,
      email,
      password: PASSWORD,
      locationId,
    });
    return loginAs(ctx.app, email, PASSWORD);
  };

  it('is refused by the server to whoever may only change the other one', async () => {
    const second = `/businesses/${biz}/second-currency`;
    const details = `/businesses/${biz}`;
    const cases = [
      // The rate: also from one location. Never the business, nor on, off and the rounding.
      {
        who: 'rate',
        permissions: ['currency:rate'],
        at: null,
        opens: true,
        statuses: [200, 200, 403, 403],
      },
      {
        who: 'rate-here',
        permissions: ['currency:rate'],
        at: loc,
        opens: true,
        statuses: [200, 200, 403, 403],
      },
      // The business: its details, and on, off and the rounding, as before. Not what the rate is.
      {
        who: 'business',
        permissions: ['business:manage'],
        at: null,
        opens: true,
        statuses: [403, 403, 200, 200],
      },
      // From one location nobody changes the business; the rate they still type.
      {
        who: 'business-here',
        permissions: ['business:manage'],
        at: loc,
        opens: false,
        statuses: [403, 403, 403, 403],
      },
      {
        who: 'both-here',
        permissions: ['business:manage', 'currency:rate'],
        at: loc,
        opens: true,
        statuses: [200, 200, 403, 403],
      },
      {
        who: 'neither',
        permissions: ['menu:manage'],
        at: null,
        opens: false,
        statuses: [403, 403, 403, 403],
      },
    ];
    for (const c of cases) {
      const token = await person(c.who, c.permissions, c.at);
      const { membership } = (await get(token, '/me')).json();
      const settings = HQ_PAGES.find((p) => p.key === 'settings')!;
      expect(canOpenPage(settings, membership), c.who).toBe(c.opens);
      const statuses = [
        await get(token, second),
        await change(token, 'PUT', `${second}/rate`, { rateMilli: 571_500, confirmJump: true }),
        await change(token, 'PUT', second, { enabled: true, step: 100 }),
        await change(token, 'PATCH', details, { fiscalYearStartMonth: 1 }),
      ].map((r) => r.statusCode);
      expect(statuses, c.who).toEqual(c.statuses);
    }
  });
});

describe('live counts', () => {
  const counts = async (token: string, locationId?: string) => {
    const res = await get(token, `/me/nav-counts${locationId ? `?locationId=${locationId}` : ''}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as NavCounts;
  };

  it('counts stock below par, orders waiting and silent devices, per location and in all', async () => {
    const { db } = owners;
    await db.delete(schema.devices).where(eq(schema.devices.orgId, org));
    expect(await counts(owner)).toEqual({
      lowStock: 0,
      ordersToReview: 0,
      offlineDevices: 0,
      creditOverLimit: 0,
      writeOffsWaiting: 0,
      transfersWaiting: 0,
      quotationsToInvoice: 0,
      oldRates: 0,
      notifications: 0,
    });

    // Stock: below par, at par, no par, archived.
    const item = (name: string, parMilli: number | null, isActive = true) => ({
      id: randomUUID(),
      orgId: org,
      businessId: biz,
      name,
      category: 'food' as const,
      baseUnit: 'g' as const,
      parMilli,
      isActive,
    });
    const items = [
      item('Low', 1000),
      item('At par', 500),
      item('No par', null),
      item('Archived', 9000, false),
    ];
    await db.insert(schema.stockItems).values(items);
    for (const locationId of [loc, otherLocation])
      await db.insert(schema.stockLevels).values(
        items.map((i) => ({
          orgId: org,
          businessId: biz,
          locationId,
          stockItemId: i.id,
          qtyMilli: 500,
          valueMinor: 0,
        })),
      );

    // None left and never delivered: no stock level, but the location counts its stock.
    await db.insert(schema.stockItems).values(item('None left', 700));
    await db.insert(schema.stockCounts).values({
      orgId: org,
      businessId: biz,
      locationId: otherLocation,
      kind: 'first',
      status: 'posted',
      postedAt: new Date(),
      entryDate: '2026-12-20',
    });

    // Devices: online, silent, never seen, revoked; at the other venue a silent tablet behind a Relay that answers.
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const device = (
      name: string,
      locationId: string,
      kind: string,
      lastSeenAt: Date | null,
      revokedAt: Date | null = null,
    ) => ({
      orgId: org,
      businessId: biz,
      locationId,
      name,
      kind,
      tokenHash: randomUUID(),
      lastSeenAt,
      revokedAt,
      ...(kind === 'relay' ? { publicKey: 'test-key' } : {}),
    });
    await db
      .insert(schema.devices)
      .values([
        device('Online', loc, 'terminal', ago(0)),
        device('Silent', loc, 'terminal', ago(10)),
        device('Never seen', loc, 'kds', null),
        device('Revoked', loc, 'terminal', ago(10), ago(5)),
        device('Behind the Relay', otherLocation, 'terminal', ago(600)),
        device('The Relay', otherLocation, 'relay', ago(0)),
      ]);

    // Online orders: one waiting, one past its time.
    const [sf] = await db
      .insert(schema.storefronts)
      .values({
        orgId: org,
        businessId: biz,
        locationId: loc,
        slug: 'nav-counts',
        displayName: 'Nav',
      })
      .returning();
    const order = (expiresAt: Date) => ({
      orgId: org,
      businessId: biz,
      locationId: loc,
      storefrontId: sf!.id,
      idempotencyKey: randomUUID(),
      requestHash: 'x',
      statusTokenHash: randomUUID(),
      guestName: 'Gia',
      guestPhone: '+15551234567',
      pickupAt: ago(-60),
      lines: [],
      subtotalMinor: 0,
      taxMinor: 0,
      totalMinor: 0,
      expiresAt,
    });
    await db.insert(schema.onlineOrders).values([order(ago(-5)), order(ago(1))]);

    expect(await counts(owner, loc)).toEqual({
      lowStock: 1,
      ordersToReview: 1,
      offlineDevices: 1,
      creditOverLimit: 0,
      writeOffsWaiting: 0,
      transfersWaiting: 0,
      quotationsToInvoice: 0,
      oldRates: 0,
      notifications: 1,
    });
    expect(await counts(owner, otherLocation)).toEqual({
      lowStock: 2,
      ordersToReview: 0,
      offlineDevices: 0,
      creditOverLimit: 0,
      writeOffsWaiting: 0,
      transfersWaiting: 0,
      quotationsToInvoice: 0,
      oldRates: 0,
      notifications: 1,
    });
    expect(await counts(owner)).toEqual({
      lowStock: 3,
      ordersToReview: 1,
      offlineDevices: 1,
      creditOverLimit: 0,
      writeOffsWaiting: 0,
      transfersWaiting: 0,
      quotationsToInvoice: 0,
      oldRates: 0,
      notifications: 1,
    });

    // The Devices page says the same: the tablet behind the Relay is marked, not called offline.
    const listed = (await get(owner, '/devices')).json().devices as Device[];
    expect(listed.filter((d) => d.behindRelay).map((d) => d.name)).toEqual(['Behind the Relay']);

    // The Relay itself going silent does count.
    await db
      .update(schema.devices)
      .set({ lastSeenAt: ago(10) })
      .where(eq(schema.devices.name, 'The Relay'));
    expect((await counts(owner, otherLocation)).offlineDevices).toBe(1);
  });

  it('counts only what the person may see', async () => {
    expect(await counts(tokens.bookkeeper!)).toEqual({
      lowStock: null,
      ordersToReview: null,
      offlineDevices: null,
      creditOverLimit: null,
      writeOffsWaiting: null,
      transfersWaiting: null,
      quotationsToInvoice: null,
      oldRates: null,
      notifications: 0,
    });
    expect(await counts(tokens.staff!)).toEqual({
      lowStock: null,
      ordersToReview: 1,
      offlineDevices: null,
      creditOverLimit: null,
      writeOffsWaiting: null,
      transfersWaiting: null,
      quotationsToInvoice: null,
      oldRates: null,
      notifications: 1,
    });
    // Someone of one location gets that location's, and is refused another's.
    expect(await counts(tokens['location manager']!)).toEqual({
      lowStock: 1,
      ordersToReview: 1,
      offlineDevices: 1,
      creditOverLimit: 0,
      writeOffsWaiting: null,
      transfersWaiting: null,
      quotationsToInvoice: 0,
      oldRates: 0,
      notifications: 1,
    });
    const url = (id: string) => `/me/nav-counts?locationId=${id}`;
    expect((await get(tokens['location manager']!, url(otherLocation))).statusCode).toBe(403);
    expect((await get(owner, url(ORG_B.ids.location))).statusCode).toBe(404);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect(await counts(other)).toMatchObject({ lowStock: 0, ordersToReview: 0 });
  });
});

describe('starred pages', () => {
  const star = (token: string, method: 'PUT' | 'DELETE', key: string) =>
    ctx.app.inject({ method, url: `/api/v1/me/page-favourites/${key}`, headers: bearer(token) });
  const starred = async (token: string) => (await get(token, '/me/page-favourites')).json().keys;

  it('are kept per person, once each, and only known pages', async () => {
    expect((await star(owner, 'PUT', 'journal')).statusCode).toBe(204);
    expect((await star(owner, 'PUT', 'rota')).statusCode).toBe(204);
    expect((await star(owner, 'PUT', 'journal')).statusCode).toBe(204);
    expect(await starred(owner)).toEqual(['journal', 'rota']);
    expect(await starred(tokens.manager!)).toEqual([]);
    expect((await star(owner, 'PUT', 'not-a-page')).statusCode).toBe(400);
    expect((await star(tokens.manager!, 'DELETE', 'journal')).statusCode).toBe(204);
    expect(await starred(owner)).toEqual(['journal', 'rota']);
    expect((await star(owner, 'DELETE', 'journal')).statusCode).toBe(204);
    expect(await starred(owner)).toEqual(['rota']);
  });
});
