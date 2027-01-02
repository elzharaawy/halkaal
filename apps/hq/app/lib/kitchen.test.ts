import type { HqKitchenAsked, KitchenLine, KitchenTicket, LineKitchen } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { clockOf } from './clock';
import {
  askedOf,
  attentionOf,
  closedBecause,
  figuresOf,
  minutes,
  paceOf,
  shortName,
  shortWhere,
  stationIn,
  tableLabel,
} from './kitchen';

// What only HQ's kitchen pages have around the shared board (its own rules: packages/ui/src/kitchen). The kitchen of the
// designs (docs/design/kitchen), at 6:47:22 PM.
const clock = clockOf('America/New_York');
const NOW = Date.parse('2026-12-31T23:47:22Z');
const ago = (mm: number, ss = 0) => new Date(NOW - (mm * 60 + ss) * 1000).toISOString();
const STATIONS = ['Grill', 'Pizza oven', 'Pasta', 'Cold', 'Bar'].map((name) => ({
  id: name.toLowerCase(),
  name,
}));

const NOTHING: LineKitchen = {
  preparingAt: null,
  readyAt: null,
  servedAt: null,
  servedByName: null,
  ask: null,
};
let ids = 0;
const line = (
  quantity: number,
  name: string,
  kitchen: Partial<LineKitchen> = {},
  more: Partial<KitchenLine> = {},
): KitchenLine => ({
  id: `l${++ids}`,
  name,
  quantity,
  course: 1,
  seat: null,
  note: null,
  modifiers: [],
  status: 'sent',
  kitchen: { ...NOTHING, ...kitchen },
  ...more,
});
const ticket = (
  orderNumber: number,
  station: string | null,
  where: string | null,
  serverName: string | null,
  sentAt: string,
  lines: KitchenLine[],
  more: Partial<KitchenTicket> = {},
): KitchenTicket => ({
  id: `t${orderNumber}`,
  orderId: `o${orderNumber}`,
  orderNumber,
  orderType: where ? 'dine_in' : 'takeaway',
  tableName: where,
  serverName,
  stationId: station,
  status: 'new',
  sentAt,
  doneAt: null,
  lines,
  online: null,
  ...more,
});
const ask = (reason: string, at: string, status: 'open' | 'kept' | 'refunded' = 'open') => ({
  ask: {
    id: 'a1',
    reason,
    at,
    byName: 'Pass',
    status,
    answeredAt: null,
    answeredByName: null,
  },
});
const MAKING = { preparingAt: ago(5) };

const board = () => ({
  stations: STATIONS,
  olderTicketIds: [] as string[],
  averageTicketSeconds: 462,
  /** As the server counts them: new, preparing, ready, urgent, older. */
  numbers: (
    [
      ['grill', 0, 1, 1, 0, 0],
      ['pizza oven', 1, 1, 1, 0, 0],
      ['pasta', 1, 2, 0, 1, 0],
      ['cold', 1, 0, 1, 0, 0],
      ['bar', 1, 0, 0, 0, 0],
      [null, 0, 0, 0, 0, 0],
    ] as const
  ).map(([stationId, fresh, preparing, ready, urgent, older]) => ({
    stationId,
    new: fresh,
    preparing,
    ready,
    urgent,
    older,
  })),
  toBump: [] as KitchenTicket[],
  stationPace: [
    { stationId: 'grill', averageSeconds: 545 },
    { stationId: 'pizza oven', averageSeconds: 418 },
    { stationId: 'pasta', averageSeconds: 580 },
    { stationId: 'cold', averageSeconds: 252 },
    { stationId: 'bar', averageSeconds: 170 },
    { stationId: null, averageSeconds: null },
  ],
  tickets: [
    ticket(41, 'pasta', '5', 'Marco Rossi', ago(16, 42), [
      line(2, 'Pappardelle ragù', MAKING),
      line(1, 'Linguine vongole', MAKING, { note: 'No chilli' }),
    ]),
    ticket(43, 'pasta', '12', 'Priya Shah', ago(11, 8), [
      line(1, 'Rigatoni alla vodka', MAKING, { note: 'Nut allergy' }),
      line(1, 'Cacio e pepe', {}, { modifiers: ['Extra parmesan'] }),
    ]),
    ticket(44, 'pizza oven', null, null, ago(8, 20), [line(2, 'Diavola', MAKING)], {
      online: {
        guestName: 'Lucia',
        pickupAt: '2027-01-01T00:05:00Z',
        pickupLabel: '19:05',
      },
    }),
    ticket(45, 'grill', '1', 'Marco Rossi', ago(6, 5), [line(1, 'Grilled sea bass', MAKING)]),
    ticket(46, 'pasta', '4', 'Marco Rossi', ago(4, 31), [line(1, 'Lasagne al forno')]),
    ticket(47, 'cold', '7', 'Chloé Dubois', ago(3, 5), [
      line(2, 'Burrata'),
      line(1, 'Bruschetta', ask('No bread left', ago(2))),
    ]),
    ticket(48, 'pizza oven', null, 'Priya Shah', ago(2, 10), [line(2, 'Margherita')]),
    ticket(49, 'bar', 'Bar 2', 'Leo Kim', ago(0, 40), [line(2, 'House red wine')]),
  ],
  readyTickets: [
    ticket(39, 'pizza oven', null, 'Priya Shah', ago(15), [line(1, 'Quattro formaggi')], {
      status: 'done',
      doneAt: ago(6, 10),
    }),
    ticket(40, 'grill', '9', 'Priya Shah', ago(12), [line(2, 'Chicken Milanese')], {
      status: 'done',
      doneAt: ago(3, 20),
    }),
    ticket(42, 'cold', '3', 'Chloé Dubois', ago(7), [line(3, 'Tiramisu')], {
      status: 'done',
      doneAt: ago(1, 5),
    }),
  ],
});

describe('the stations page', () => {
  it('has its four figures from the numbers of the station cards', () => {
    const b = board();
    expect(figuresOf(b, NOW)).toEqual({
      fresh: 4,
      preparing: 4,
      ready: 3,
      urgent: 1,
      late: { orderNumber: 41, where: 'Table 5', station: 'Pasta' },
      // #39, ready for 6:10.
      longestWait: 370,
      onPaidBills: 0,
    });
    // Food of a bill that was paid meanwhile is on no station's card, as on the kitchen screen; here it is named.
    b.numbers[0]!.ready = 0;
    expect(figuresOf(b, NOW)).toMatchObject({ ready: 2, onPaidBills: 1 });
    b.readyTickets = [];
    b.tickets = [];
    expect(figuresOf(b, NOW)).toMatchObject({ longestWait: null, late: null, onPaidBills: 0 });
  });

  it('adds each station’s oldest open ticket and its average', () => {
    const b = board();
    const pace = (station: string) => paceOf(b, station, NOW);
    expect(['grill', 'pizza oven', 'pasta', 'cold', 'bar'].map(pace)).toEqual([
      { oldest: 365, average: 545 },
      { oldest: 500, average: 418 },
      { oldest: 1_002, average: 580 },
      { oldest: 185, average: 252 },
      { oldest: 40, average: 170 },
    ]);
    expect(pace('none')).toEqual({ oldest: null, average: null });
    expect(pace('all')).toEqual({ oldest: 1_002, average: 462 });
  });

  it('keeps tickets of earlier days out of them, and names them apart', () => {
    const b = board();
    b.tickets.unshift(
      ticket(7, 'grill', 'T2', 'Ana Costa', '2026-12-21T20:00:00Z', [line(1, 'Steak')]),
    );
    b.olderTicketIds = ['t7'];
    expect(paceOf(b, 'grill', NOW).oldest).toBe(365);
    expect(figuresOf(b, NOW).late).toMatchObject({ orderNumber: 41 });
    expect(attentionOf(b, NOW, clock).at(-1)).toMatchObject({
      kind: 'older',
      orderId: 'o7',
      title: '#7 · Table T2 is from Dec 21',
      detail: 'Grill · 1× Steak · not finished that day',
    });
    // One that was finished that day, and that nobody took off the kitchen's screen.
    b.toBump = [
      ticket(3, 'grill', null, null, '2026-12-20T20:00:00Z', [line(1, 'Steak')], {
        status: 'done',
        doneAt: '2026-12-20T20:10:00Z',
      }),
    ];
    b.olderTicketIds.push('t3');
    expect(attentionOf(b, NOW, clock).filter((a) => a.kind === 'older')).toMatchObject([
      {
        orderId: null,
        title: '2 tickets are from earlier days',
        detail: 'The oldest is #3 of Dec 20 · bump them if they were made',
      },
    ]);
  });

  it('opens the station of the address, or all of them when it is gone', () => {
    const at = (q: string) => stationIn(new URLSearchParams(q), STATIONS);
    expect([at(''), at('station=pasta'), at('station=none'), at('station=gone')]).toEqual([
      'all',
      'pasta',
      'none',
      'all',
    ]);
  });
});

describe('what needs attention', () => {
  it('is what the design lists, in its order', () => {
    expect(
      attentionOf(board(), NOW, clock).map(({ kind, title, detail }) => [kind, title, detail]),
    ).toEqual([
      [
        'late',
        '#41 · Table 5 is 16 min old',
        'Pasta · 2× Pappardelle ragù, 1× Linguine vongole · Marco R.',
      ],
      [
        'ask',
        'Can’t make 1× Bruschetta for #47 · Table 7',
        'Cold · No bread left · waiting for Chloé D. to answer',
      ],
      ['ready', '#39 · Takeaway has been ready for 6 min', 'Pizza oven · 1× Quattro formaggi'],
    ]);
  });

  it('can say that ready food was served, and nothing else', () => {
    expect(attentionOf(board(), NOW, clock).map((a) => a.toServe)).toEqual([null, null, 't39']);
  });

  it('calls a table, a guest and a waiter as people do', () => {
    const b = board();
    const where = (n: number) =>
      shortWhere([...b.tickets, ...b.readyTickets].find((t) => t.orderNumber === n)!);
    expect([46, 48, 49, 44].map(where)).toEqual(['Table 4', 'Takeaway', 'Bar 2', 'Online']);
    expect(shortWhere({ ...b.tickets[6]!, orderType: 'delivery' })).toBe('Delivery');
    expect(['4', 'T1', '12b', 'Bar 2', 'Table 9', 'Patio'].map(tableLabel)).toEqual([
      'Table 4',
      'Table T1',
      'Table 12b',
      'Bar 2',
      'Table 9',
      'Patio',
    ]);
    expect([shortName('Hiil'), shortName(' '), shortName(null)]).toEqual(['Hiil', null, null]);
    expect([minutes(40), minutes(60), minutes(1_002)]).toEqual(['<1 min', '1 min', '16 min']);
  });
});

describe('a venue with a Relay', () => {
  it('takes no taps while the Relay is away or too old, and says why and how old the picture is', () => {
    const at = { location: { id: 'x', name: 'Camden', businessName: 'N', timezone: 'UTC' } };
    const why = (
      link: 'cloud' | 'relay' | 'relay_offline',
      relayTooOld = false,
      relaySeenAt: string | null = ago(12),
    ) => closedBecause({ ...at, link, relayTooOld, relaySeenAt }, NOW, clock);
    expect(why('cloud')).toBeNull();
    expect(why('relay')).toBeNull();
    expect(why('relay', true)).toMatch(/Camden is too old to take changes from HQ/);
    expect(why('relay_offline')).toBe(
      'The Relay at Camden cannot be reached. This is the kitchen as it was 12 min ago (6:35 PM). You can change tickets here again once it is back; its own kitchen screens go on working.',
    );
    expect(why('relay_offline', false, '2026-12-30T20:05:00Z')).toContain('(Dec 30, 3:05 PM)');
    // Paired, and never heard.
    expect(why('relay_offline', false, null)).toContain('It has not sent anything yet.');
  });

  it('says what became of a tap the Relay was asked for, for a short while', () => {
    const asked = (status: HqKitchenAsked['status'], s = 1, detail: string | null = null) => ({
      asked: [
        {
          id: 'c1',
          action: 'bump' as const,
          ticketId: 't41',
          status,
          detail,
          createdAt: ago(0, s),
        },
      ],
    });
    expect(askedOf(asked('waiting'), 't41', NOW)).toEqual({ waiting: true, problem: null });
    expect(askedOf(asked('waiting'), 't43', NOW)).toEqual({ waiting: false, problem: null });
    expect(askedOf(asked('waiting'), null, NOW).waiting).toBe(false);
    expect(askedOf(asked('refused', 2, 'It moved'), 't41', NOW).problem).toBe('It moved');
    expect(askedOf(asked('expired', 61), 't41', NOW).problem).toMatch(/did not answer in time/);
    expect(askedOf(asked('expired', 120), 't41', NOW).problem).toBeNull();
  });
});
