import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoutesStub, Outlet } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationClock } from '../components/location-clock';

// Pages drawn from the data their loaders would give them, by a server in another time zone than the restaurant.
process.env.TZ = 'Asia/Kolkata';
// The first import of a page compiles everything it uses.
vi.setConfig({ testTimeout: 60_000 });

const answers = vi.hoisted(() => ({ next: {} as unknown }));
vi.mock('../lib/api.server', () => ({
  api: () => Promise.resolve({ ok: true, data: answers.next }),
  apiOrThrow: () =>
    Promise.resolve({ locations: [{ id: 'l1', kind: 'venue', timezone: 'America/Los_Angeles' }] }),
}));
vi.mock('../lib/session.server', () => ({ readLocationId: () => Promise.resolve('l1') }));

const LOCATIONS = [
  { id: 'l0', name: 'New York', kind: 'venue', timezone: 'America/New_York' },
  { id: 'l1', name: 'Los Angeles', kind: 'venue', timezone: 'America/Los_Angeles' },
];

interface Viewer {
  permissions?: string[];
  subscription?: { access: string };
}

async function draw(
  page: () => Promise<{ default: unknown }>,
  loaderData: object,
  { permissions = ['inventory:manage'], subscription }: Viewer = {},
) {
  const Page = (await page()).default as ComponentType<{ loaderData: object }>;
  const Stub = createRoutesStub([
    {
      id: 'routes/app-layout',
      path: '/',
      Component: () => (
        <LocationClock locations={LOCATIONS} currentLocationId="l1">
          <Outlet />
        </LocationClock>
      ),
      children: [{ index: true, Component: () => <Page loaderData={loaderData} /> }],
    },
  ]);
  return renderToStaticMarkup(
    <Stub
      hydrationData={{
        loaderData: {
          'routes/app-layout': {
            me: { membership: { permissions, locationId: null } },
            currentLocationId: 'l1',
            subscription: subscription ?? null,
          },
        },
      }}
    />,
  );
}

/** What a person reads on the page. */
async function read(page: () => Promise<{ default: unknown }>, loaderData: object) {
  return (await draw(page, loaderData))
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ');
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T18:00:00Z'), toFake: ['Date'] });
});

const dish = {
  id: 'k1',
  name: 'Diavola',
  quantity: 2,
  course: 1,
  seat: null,
  note: null,
  modifiers: [],
  status: 'sent',
  kitchen: null,
};
/** A kitchen at 10 AM in Los Angeles: a ticket of today, one of an earlier day, and something sold out. */
const kitchen = {
  board: {
    now: '2026-12-24T18:00:00Z', // 10 AM in Los Angeles
    location: {
      id: 'l1',
      name: 'Los Angeles',
      businessName: 'Nonna’s Kitchen',
      timezone: 'America/Los_Angeles',
    },
    courseNames: ['Starters', 'Mains', 'Desserts'],
    link: 'cloud',
    relayTooOld: false,
    relaySeenAt: null,
    stations: [{ id: 's1', name: 'Pizza oven' }],
    numbers: [
      { stationId: 's1', new: 1, preparing: 0, ready: 0, urgent: 0, older: 1 },
      { stationId: null, new: 0, preparing: 0, ready: 0, urgent: 0, older: 0 },
    ],
    tickets: [
      {
        id: 't1',
        orderId: 'o1',
        orderNumber: 44,
        orderType: 'takeaway',
        tableName: null,
        serverName: null,
        stationId: 's1',
        status: 'new',
        sentAt: '2026-12-24T17:51:40Z',
        doneAt: null,
        lines: [dish],
        online: { guestName: 'Lucia', pickupAt: '2026-12-24T18:30:00Z', pickupLabel: '10:30' },
      },
    ],
    // Sent at 10 PM there, which was already the 23rd in London.
    toBump: [
      {
        id: 't0',
        orderId: 'o0',
        orderNumber: 7,
        orderType: 'dine_in',
        tableName: '4',
        serverName: 'Ana Costa',
        stationId: 's1',
        status: 'done',
        sentAt: '2026-12-23T06:00:00Z',
        doneAt: '2026-12-23T06:10:00Z',
        lines: [{ ...dish, id: 'k0' }],
        online: null,
      },
    ],
    olderTicketIds: ['t0'],
    readyTickets: [],
    doneToday: 0,
    averageTicketSeconds: null,
    stationPace: [],
    soldOutItems: [
      {
        id: 'i1',
        name: 'Burrata',
        categoryName: 'Starters',
        stationName: 'Cold',
        since: '2026-12-24T17:20:00Z',
      },
    ],
    asked: [],
  },
};

describe('the kitchen pages', () => {
  const PAGES = [
    () => import('./kitchen-orders'),
    () => import('./kitchen-display'),
    () => import('./kitchen'),
  ];
  const board = {
    ...kitchen.board,
    // Ready for 10 minutes: the stations page offers to mark it served.
    readyTickets: [
      { ...kitchen.board.tickets[0], id: 't2', status: 'done', doneAt: '2026-12-24T17:50:00Z' },
    ],
  };
  /** The buttons that change something in the kitchen, page by page. */
  const buttons = async (more: object, viewer: Viewer) => {
    const found: string[][] = [];
    for (const page of PAGES) {
      const html = await draw(page, { board: { ...board, ...more } }, viewer);
      const all = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(
        ([, props, inside]) =>
          /aria-label="([^"]*)"/.exec(props!)?.[1] ?? inside!.replace(/<[^>]+>/g, '').trim(),
      );
      found.push(
        all.filter((b) =>
          /^(Start cooking: (?!\d+ tickets?$)|Bump ticket: |.*Tap when|Can’t make|Undo|Recall|86 |Mark served|.* back on$)/.test(
            b,
          ),
        ),
      );
    }
    return found;
  };
  const manager = { permissions: ['pos:use', 'menu:manage'], subscription: { access: 'full' } };

  it('offer every button to somebody who may use them, and 86 only to who changes the menu', async () => {
    const [orders, display, stations] = await buttons({}, manager);
    expect(orders).toEqual(['Start cooking: #44 · Lucia', 'Bump ticket: 4', 'Recall last bumped']);
    expect(display).toEqual([
      '2× Diavola: Sent. Tap when preparing',
      'Can’t make this: Diavola',
      'Start cooking: #44 · Lucia',
      expect.stringContaining('Diavola'),
      expect.stringContaining('Can’t make this'),
      'Bump ticket: 4',
      'Recall last bumped',
      '86 an item',
    ]);
    expect(stations).toEqual(['Mark served', 'Burrata back on']);
    const waiter = await buttons({}, { ...manager, permissions: ['pos:use'] });
    expect(waiter[1]).not.toContain('86 an item');
    expect(waiter[2]).toEqual(['Mark served']);
  });

  it('offer none that cannot work: the Relay is away or too old, or the organisation only reads', async () => {
    const away = { link: 'relay_offline', relaySeenAt: '2026-12-24T17:48:00Z' };
    expect(await buttons(away, manager)).toEqual([[], [], []]);
    // What is sold out is HQ's own: an old Relay takes it with the menu.
    expect(await buttons({ link: 'relay', relayTooOld: true }, manager)).toEqual([
      [],
      ['86 an item'],
      ['Burrata back on'],
    ]);
    expect(await buttons({}, { ...manager, subscription: { access: 'read_only' } })).toEqual([
      [],
      [],
      [],
    ]);
    // The tickets are still shown, and how old the picture is.
    for (const page of PAGES)
      expect(await read(page, { board: { ...board, ...away } })).toMatch(
        /The Relay at Los Angeles cannot be reached\. This is the kitchen as it was 12 min ago \(9:48 AM\)\..*Diavola/,
      );
  });
});

describe('times', () => {
  it('are the location’s, not the server’s or the browser’s', async () => {
    const waste = await read(() => import('./inventory-waste'), {
      waste: {
        totalMinor: 100,
        waste: [
          {
            id: 'w1',
            occurredAt: '2026-12-24T05:30:00Z', // 9:30 PM the evening before in Los Angeles
            stockItemName: 'Flour',
            note: null,
            qtyMilli: 1000,
            baseUnit: 'g',
            valueMinor: 100,
            reason: 'spoiled',
            loggedByName: 'Ana',
          },
        ],
      },
      locationId: 'l1',
      locationName: 'Los Angeles',
      items: [],
      levels: [],
      places: [],
    });
    expect(waste).toContain('Yesterday 9:30 PM');

    const counts = await read(() => import('./counts'), {
      locationId: 'l1',
      locationName: 'Los Angeles',
      items: [],
      places: [],
      counts: [
        {
          id: 'c1',
          kind: 'first',
          status: 'posted',
          startedAt: '2026-12-24T05:30:00Z',
          startedByName: 'Ana',
          lineCount: 1,
          totalValueMinor: 100,
        },
      ],
    });
    expect(counts).toContain('Dec 23, 2026');
  });

  it('are the location’s on the kitchen pages too', async () => {
    const orders = await read(() => import('./kitchen-orders'), kitchen);
    // The kitchen screen's card: its words for an online order, its timer and its button.
    expect(orders).toMatch(/Lucia .*Online · pickup 10:30.* 8:20 .*Diavola .*Start cooking/);
    expect(orders).toMatch(/From earlier days · 1 .*Dec 22/);
    const display = await read(() => import('./kitchen-display'), kitchen);
    expect(display).toMatch(/10:00:00 AM .*Showing 1 kitchen ticket · 1 from an earlier day/);
    expect(display).toMatch(/8:20 .*Dec 22/);
    const stations = await read(() => import('./kitchen'), kitchen);
    expect(stations).toMatch(/Updated 10:00:00 AM .*Burrata Cold · since 9:20 AM/);
  });

  it('are never formatted without saying in which time zone', () => {
    const root = join(import.meta.dirname, '..');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (f) => /\.tsx?$/.test(f) && !f.includes('.test.'),
    );
    const loose: string[] = [];
    for (const f of files) {
      const src = readFileSync(join(root, f), 'utf8');
      // toLocale…('en-US', { … }) and Intl.DateTimeFormat: their options must name a zone.
      for (const m of src.matchAll(
        /(toLocale(?:Date|Time)?String|DateTimeFormat)\(\s*'[^']+',\s*\{([^}]*)\}/g,
      ))
        if (
          !/timeZone/.test(m[2]!) &&
          (m[1] !== 'toLocaleString' || /month|day|hour|dateStyle|timeStyle/.test(m[2]!))
        )
          loose.push(`${f}: ${m[0].replace(/\s+/g, ' ').slice(0, 90)}`);
      for (const m of src.matchAll(
        /toDateString\(|[A-Za-z]At\.slice\(0, 10\)|\.at\.slice\(0, 10\)/g,
      ))
        loose.push(`${f}: ${m[0]}`);
    }
    expect(loose).toEqual([]);
  });
});

describe('purchase orders', () => {
  const order = (n: number, status: string, expectedDate: string | null) => ({
    id: `po${n}`,
    number: n,
    supplierName: `Supplier ${n}`,
    status,
    expectedDate,
    lineCount: 1,
    totalMinor: 1000,
    createdByName: 'Ana',
  });

  it('keeps overdue ones out of "Arriving this week" and says they are late', async () => {
    const page = await read(() => import('./purchasing'), {
      locationName: 'Los Angeles',
      today: '2026-12-24',
      owedMinor: 0,
      dueSoon: 0,
      orders: [
        order(1, 'sent', '2026-12-10'),
        order(2, 'part_received', '2026-12-23'),
        order(3, 'sent', '2026-12-24'),
        order(4, 'sent', '2026-12-31'),
        order(5, 'sent', '2027-01-15'),
        order(6, 'received', '2026-12-01'),
      ],
    });
    expect(page).toMatch(/Arriving this week 2 Next: Supplier 3/);
    expect(page).toContain('2 overdue');
    expect(page.match(/Overdue/g)).toHaveLength(2); // the two rows, not the received one
  });
});

describe('words', () => {
  const bill = (n: number, balanceMinor: number) => ({
    id: `b${n}`,
    supplierName: `Supplier ${n}`,
    status: balanceMinor ? 'open' : 'paid',
    dueDate: '2027-02-01',
    billDate: '2026-12-01',
    amountMinor: 1000,
    balanceMinor,
    paidMinor: 1000 - balanceMinor,
    creditedMinor: 0,
    credits: [],
    payments: [],
    items: [],
    lines: [],
  });
  const bills = (list: object[]) =>
    read(() => import('./purchasing-bills'), {
      locationId: 'l1',
      locationName: 'Los Angeles',
      bills: list,
      categories: [],
      suppliers: [],
      items: [],
      places: [],
    });

  it('one unpaid bill, two unpaid bills', async () => {
    expect(await bills([bill(1, 1000), bill(2, 0)])).toContain('1 unpaid bill ');
    expect(await bills([bill(1, 1000), bill(2, 500)])).toContain('2 unpaid bills');
  });

  it('one shift published or copied, two shifts', async () => {
    const { action } = await import('./rota');
    const say = async (intent: string, n: number) => {
      answers.next = { published: n, copied: n };
      const body = new URLSearchParams({ intent, week: '2026-12-21' });
      const request = new Request('http://hq.test/rota', { method: 'POST', body });
      return (await action({ request, context: {}, params: {} } as never)) as { message: string };
    };
    expect((await say('publish', 1)).message).toMatch(/^Published 1 shift:/);
    expect((await say('publish', 2)).message).toMatch(/^Published 2 shifts:/);
    expect((await say('copy', 1)).message).toMatch(/^Copied 1 shift from/);
    expect((await say('copy', 3)).message).toMatch(/^Copied 3 shifts from/);
  });

  it('receiving goods names the permission as people know it', async () => {
    const page = await read(() => import('./purchasing-receive'), {
      places: [],
      order: {
        id: 'po1',
        number: 1,
        supplierName: 'Molino',
        status: 'sent',
        lines: [
          {
            id: 'l1',
            stockItemName: 'Flour',
            unitName: 'Sack',
            orderedMilli: 1000,
            receivedMilli: 0,
            unitPriceMinor: 2000,
            lastPriceMinor: 2000,
          },
        ],
      },
    });
    expect(page).toContain('Posts: Inventory');
    expect(page).not.toMatch(/inventory:receive/);
  });

  it('a blank journal is not out of balance', async () => {
    const page = await read(() => import('./finance-journal-new'), {
      businessId: 'b',
      today: '2026-12-24',
      accounts: [],
      locations: [],
      draft: null,
    });
    expect(page).not.toContain('Out of balance');
    expect(page).toContain('Enter the debits and credits');
  });

  const recipe = (unitCosts: object[]) =>
    read(() => import('./recipe'), {
      businessId: 'b',
      locationName: 'Los Angeles',
      items: [
        { id: 'flour', name: 'Flour', baseUnit: 'g', isActive: true, isPrepared: false },
        { id: 'salt', name: 'Salt', baseUnit: 'g', isActive: true, isPrepared: false },
      ],
      detail: {
        target: {
          kind: 'menu_item',
          id: 'm1',
          name: 'Pizza',
          priceMinor: 1000,
          baseUnit: null,
          context: 'Mains',
        },
        current: {
          id: 'v1',
          validFrom: '2026-01-01T12:00:00Z',
          yieldMilli: 1000,
          lines: [
            { stockItemId: 'flour', qtyMilli: 100_000, wastePpm: 0 },
            { stockItemId: 'salt', qtyMilli: 1_000, wastePpm: 0 },
          ],
        },
        versions: [],
        cost: null,
        modifiers: [],
        unitCosts,
      },
    });

  it('food cost and margin are unknown while an ingredient has no cost', async () => {
    const flour = { stockItemId: 'flour', qtyMilli: 1_000_000, valueMinor: 1_000 };
    const salt = { stockItemId: 'salt', qtyMilli: 1_000_000, valueMinor: 1_000 };
    for (const costs of [[], [flour]]) {
      const page = await recipe(costs);
      expect(page).toMatch(/Food cost — /);
      expect(page).toMatch(/Margin — /);
    }
    expect(await recipe([flour, salt])).toMatch(/Food cost 10\.1% /);
  });
});

describe('stock items', () => {
  it('warn about an item at zero that never had a delivery', async () => {
    const { default: Page } = await import('./inventory');
    const html = (counted: boolean) => {
      const Stub = createRoutesStub([
        {
          id: 'routes/app-layout',
          path: '/',
          Component: () => {
            const P = Page as unknown as ComponentType<{ loaderData: object }>;
            return (
              <P
                loaderData={{
                  businessId: 'b',
                  businessName: 'B',
                  locationId: 'l1',
                  locationName: 'L',
                  categories: [],
                  suppliers: [],
                  levels: [],
                  counted,
                  reconciliation: null,
                  items: [
                    {
                      id: 'i1',
                      name: 'Saffron',
                      category: 'food',
                      baseUnit: 'g',
                      isActive: true,
                      isPrepared: false,
                      parMilli: 5_000,
                      units: [],
                      supplierIds: [],
                      sku: null,
                    },
                  ],
                }}
              />
            );
          },
        },
      ]);
      return renderToStaticMarkup(<Stub />);
    };
    expect(html(true)).toContain('<span class="text-warning">0 g</span>');
    expect(html(false)).not.toContain('text-warning'); // nothing counted there: not known
  });
});
