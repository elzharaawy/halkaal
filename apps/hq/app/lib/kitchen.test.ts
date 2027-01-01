import type { HqKitchenAsked, KitchenLine, KitchenTicket, LineKitchen } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { clockOf } from './clock';
import {
  askedOf,
  atStation,
  attentionOf,
  closedBecause,
  cooked,
  cookedTone,
  displayTicketsOf,
  isAlert,
  minutes,
  pack,
  personOf,
  shortName,
  stationCards,
  stationChips,
  stationIn,
  stepsOf,
  stopwatch,
  tableLabel,
  ticketsOf,
  toneOf,
  whereOf,
  shortWhere,
} from './kitchen';

// The kitchen of the designs (docs/design/kitchen), at 6:47:22 PM.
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
const all = () => ticketsOf(board());
const one = (n: number, from = all()) => from.find((t) => t.orderNumber === n)!;

describe('the board', () => {
  it('has the numbers of the designs, the same on every page', () => {
    const tickets = all();
    const column = (c: string) => tickets.filter((t) => t.column === c).map((t) => t.orderNumber);
    expect(column('new')).toEqual([46, 47, 48, 49]);
    expect(column('preparing')).toEqual([41, 43, 44, 45]);
    expect(column('ready')).toEqual([39, 40, 42]);
    const chips = (list = tickets) =>
      stationChips(STATIONS, list, 'all').map((c) => `${c.label} ${c.count}`);
    expect(chips()).toEqual([
      'All stations 11',
      'Grill 2',
      'Pizza oven 3',
      'Pasta 3',
      'Cold 2',
      'Bar 1',
    ]);
    expect(chips(tickets.filter((t) => t.column !== 'ready'))).toEqual([
      'All stations 8',
      'Grill 1',
      'Pizza oven 2',
      'Pasta 3',
      'Cold 1',
      'Bar 1',
    ]);
    expect(
      stationCards(board(), tickets, NOW).map((s) => [
        s.name,
        s.new,
        s.preparing,
        s.ready,
        s.urgent,
        stopwatch(s.oldest!),
        stopwatch(s.average!),
      ]),
    ).toEqual([
      ['Grill', 0, 1, 1, 0, '6:05', '9:05'],
      ['Pizza oven', 1, 1, 1, 0, '8:20', '6:58'],
      ['Pasta', 1, 2, 0, 1, '16:42', '9:40'],
      ['Cold', 1, 0, 1, 0, '3:05', '4:12'],
      ['Bar', 1, 0, 0, 0, '0:40', '2:50'],
    ]);
  });

  it('colours by time: 10 and 15 minutes to make it, 5 and 10 to serve it', () => {
    const tickets = all();
    expect([41, 43, 44, 39, 40].map((n) => toneOf(one(n, tickets), NOW))).toEqual([
      'danger',
      'warning',
      'none',
      'warning',
      'none',
    ]);
    const later = NOW + 4 * 60_000;
    expect(toneOf(one(39, tickets), later)).toBe('danger');
  });

  it('shows a ticket of a removed station, and the ones without, together', () => {
    const b = board();
    b.stations = STATIONS.filter((s) => s.id !== 'bar');
    b.tickets.push(ticket(50, null, null, null, ago(1), [line(1, 'Water')]));
    const tickets = ticketsOf(b);
    expect(stationChips(b.stations, tickets, 'all').at(-1)).toEqual({
      value: 'none',
      label: 'No station',
      count: 2,
    });
    expect(atStation(tickets, 'none').map((t) => t.orderNumber)).toEqual([49, 50]);
    expect(stationCards(b, tickets, NOW).at(-1)).toMatchObject({ id: null, new: 2 });
    // Open on it, the last one leaves: the chip stays.
    expect(stationChips(b.stations, [], 'none').at(-1)!.value).toBe('none');
    expect(stationChips(b.stations, [], 'all').at(-1)!.value).toBe('cold');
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

  it('keeps tickets of earlier days out of the numbers, and names them', () => {
    const b = board();
    b.tickets.unshift(
      ticket(7, 'grill', 'T2', 'Ana Costa', '2026-12-21T20:00:00Z', [line(1, 'Steak')]),
    );
    b.olderTicketIds = ['t7'];
    let tickets = ticketsOf(b);
    expect(stationCards(b, tickets, NOW)[0]).toMatchObject({ new: 0, urgent: 0, oldest: 365 });
    expect(attentionOf(tickets, NOW, clock).at(-1)).toMatchObject({
      kind: 'older',
      orderId: 'o7',
      title: '#7 · Table T2 is from Dec 21',
    });
    b.tickets.unshift(ticket(3, 'grill', null, null, '2026-12-20T20:00:00Z', [line(1, 'Steak')]));
    b.olderTicketIds.push('t3');
    tickets = ticketsOf(b);
    expect(attentionOf(tickets, NOW, clock).filter((a) => a.kind === 'older')).toMatchObject([
      {
        orderId: null,
        title: '2 tickets are from earlier days',
        detail: 'The oldest is #3 of Dec 20 · bump them if they were made',
      },
    ]);
  });
});

describe('what a card says', () => {
  it('where it goes, and who to ask', () => {
    const say = (n: number) =>
      [whereOf(one(n), clock), personOf(one(n))].filter(Boolean).join(' · ');
    expect(say(46)).toBe('Dine-in · Table 4 · Marco R.');
    expect(say(48)).toBe('Takeaway · Priya S.');
    expect(say(49)).toBe('Dine-in · Bar 2 · Leo K.');
    expect(say(44)).toBe('Online · Pickup 7:05 PM · Lucia');
    const delivery = { ...one(48), orderType: 'delivery' as const, deliveryName: 'Lucia' };
    expect(whereOf(delivery, clock)).toBe('Delivery · Lucia');
    expect(personOf(delivery)).toBe('Priya S.');
    expect(shortWhere(delivery)).toBe('Delivery');
    expect(['4', 'T1', '12b', 'Bar 2', 'Table 9', 'Patio'].map(tableLabel)).toEqual([
      'Table 4',
      'Table T1',
      'Table 12b',
      'Bar 2',
      'Table 9',
      'Patio',
    ]);
    expect([shortName('Hiil'), shortName(' '), shortName(null)]).toEqual(['Hiil', null, null]);
  });

  it('times and allergies', () => {
    expect([minutes(40), minutes(60), minutes(1_002)]).toEqual(['<1 min', '1 min', '16 min']);
    expect(['Nut allergy', 'COELIAC', 'No chilli'].map(isAlert)).toEqual([true, true, false]);
  });
});

describe('the buttons', () => {
  it('send each item’s step from what the card shows, never one the waiter has to answer about', () => {
    const steps = (n: number) => {
      const t = one(n);
      return stepsOf(t).map((s) => [t.lines.find((l) => l.id === s.lineId)!.name, s.from, s.to]);
    };
    expect(steps(47)).toEqual([['Burrata', 'sent', 'preparing']]);
    expect(steps(43)).toEqual([
      ['Rigatoni alla vodka', 'preparing', 'ready'],
      ['Cacio e pepe', 'sent', 'ready'],
    ]);
  });

  it('have nothing to send when all that is left waits for the waiter, was cancelled or given back', () => {
    const b = board();
    b.tickets = [
      ticket(60, 'grill', '1', null, ago(3), [
        line(1, 'Made', { ...MAKING, readyAt: ago(1) }),
        line(1, 'Asked', ask('Sold out', ago(1))),
        line(1, 'Cancelled', {}, { status: 'void' }),
        line(1, 'Given back', ask('Sold out', ago(1), 'refunded')),
      ]),
    ];
    const [t] = ticketsOf(b);
    expect(t!.column).toBe('preparing');
    expect(stepsOf(t!)).toEqual([]);
  });

  it('cannot be tapped while the Relay is away or too old, and say why', () => {
    const at = { location: { id: 'x', name: 'Camden', businessName: 'N', timezone: 'UTC' } };
    const why = (link: 'cloud' | 'relay' | 'relay_offline', relayTooOld = false) =>
      closedBecause({ ...at, link, relayTooOld });
    expect(why('cloud')).toBeNull();
    expect(why('relay')).toBeNull();
    expect(why('relay', true)).toMatch(/Camden is too old/);
    expect(why('relay_offline')).toMatch(/Camden cannot be reached/);
  });

  it('say what became of a tap the Relay was asked for, for a short while', () => {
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

describe('the display', () => {
  it('shows what the kitchen screen shows: to make, and finished until it is bumped, at the time it took', () => {
    const made = { readyAt: ago(2) };
    const board = {
      stations: STATIONS,
      olderTicketIds: [],
      tickets: [ticket(1, 'grill', '4', 'Marco Rossi', ago(5), [line(1, 'Steak')])],
      toBump: [
        ticket(2, 'grill', '5', 'Marco Rossi', ago(14), [line(1, 'Soup', made)], {
          status: 'done',
          doneAt: ago(2),
        }),
      ],
    };
    const cards = displayTicketsOf(board);
    expect(cards.map((t) => [t.orderNumber, t.column])).toEqual([
      [2, 'ready'],
      [1, 'new'],
    ]);
    // 12 minutes, however long it waits to be bumped.
    expect(cards.map((t) => cooked(t, NOW))).toEqual([12 * 60, 5 * 60]);
    expect(cards.map((t) => cookedTone(t, NOW))).toEqual(['warning', 'none']);
  });

  it('fills its columns from the oldest ticket on, as the design does', () => {
    const open = all().filter((t) => t.column !== 'ready');
    const packed = (n: number) => pack(open, n).map((c) => c.map((t) => t.orderNumber));
    expect(packed(4)).toEqual([
      [41, 46],
      [43, 47],
      [44, 48],
      [45, 49],
    ]);
    expect(packed(1)).toEqual([[41, 43, 44, 45, 46, 47, 48, 49]]);
    expect(packed(0)).toEqual(packed(1));
  });
});

describe('what needs attention', () => {
  it('is what the design lists, in its order', () => {
    expect(
      attentionOf(all(), NOW, clock).map(({ kind, title, detail }) => [kind, title, detail]),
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
});
