import type {
  KitchenAsk,
  KitchenBoard,
  KitchenLine,
  KitchenTicket,
  LineKitchen,
} from '@tably/domain';
import { describe, expect, it } from 'vitest';
import {
  arrived,
  byCourse,
  filterTickets,
  formatElapsed,
  leftToMake,
  packColumns,
  stationCards,
  stationChips,
  summary,
  ticketSubtitle,
  ticketTitle,
  ticketTone,
  unseenWithoutStation,
  waitsForWaiter,
  withStep,
  withTicket,
} from './board';
import { chosenStation } from './api';

const NOW = Date.parse('2026-12-18T14:06:00Z');
let n = 0;
function ticket(over: Partial<KitchenTicket> & { minutesAgo?: number } = {}): KitchenTicket {
  const { minutesAgo = 5, ...rest } = over;
  n += 1;
  return {
    id: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`,
    orderId: '00000000-0000-7000-8000-000000000999',
    orderNumber: n,
    orderType: 'dine_in',
    tableName: `T${n}`,
    serverName: 'Marco Rossi',
    stationId: null,
    status: 'new',
    sentAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    doneAt: null,
    lines: [],
    online: null,
    ...rest,
  };
}

describe('timers', () => {
  it('formats minutes and seconds', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(465)).toBe('7:45');
    expect(formatElapsed(16 * 60 + 42)).toBe('16:42');
    expect(formatElapsed(75 * 60 + 3)).toBe('75:03');
  });

  it('colours by age: fresh under 3 min, amber from 10, red from 15', () => {
    expect(ticketTone(40)).toBe('fresh');
    expect(ticketTone(3 * 60)).toBe('normal');
    expect(ticketTone(10 * 60)).toBe('warn');
    expect(ticketTone(15 * 60)).toBe('late');
  });
});

describe('stations', () => {
  const grill = '00000000-0000-7000-8000-0000000000a1';
  const bar = '00000000-0000-7000-8000-0000000000a2';
  const tickets = [ticket({ stationId: grill }), ticket({ stationId: grill }), ticket()];
  const board = {
    stations: [
      { id: grill, name: 'Grill' },
      { id: bar, name: 'Bar' },
    ],
    tickets,
  };

  it('counts tickets per station and adds "No station" only when needed', () => {
    expect(stationChips(board).map((c) => `${c.label} ${c.count}`)).toEqual([
      'All 3',
      'Grill 2',
      'Bar 0',
      'No station 1',
    ]);
    expect(stationChips({ ...board, tickets: tickets.slice(0, 2) }).at(-1)?.label).toBe('Bar');
  });

  it('filters', () => {
    expect(filterTickets(tickets, 'all')).toHaveLength(3);
    expect(filterTickets(tickets, grill)).toHaveLength(2);
    expect(filterTickets(tickets, 'none')).toHaveLength(1);
    expect(filterTickets(tickets, bar)).toHaveLength(0);
  });
});

describe('a screen set to one kitchen', () => {
  it('still shows that kitchen after a reload', () => {
    localStorage.clear();
    // A new screen has none: it begins on the start page.
    expect(chosenStation.get()).toBeNull();
    chosenStation.set('grill');
    expect(chosenStation.get()).toBe('grill');
    localStorage.clear();
  });

  it('says how many tickets no kitchen has, unless they are on the screen already', () => {
    const tickets = [ticket({ stationId: 'grill' }), ticket(), ticket()];
    expect(unseenWithoutStation(tickets, 'grill')).toBe(2);
    expect(unseenWithoutStation(tickets, 'all')).toBe(0);
    expect(unseenWithoutStation(tickets, 'none')).toBe(0);
    expect(unseenWithoutStation(tickets.slice(0, 1), 'grill')).toBe(0);
  });
});

describe('layout', () => {
  it('fills the top row oldest first, then the shortest column', () => {
    const big = ticket({
      lines: Array.from({ length: 6 }, (_, i) => ({
        id: `l${i}`,
        name: 'Item',
        quantity: 1,
        course: 1,
        seat: null,
        note: null,
        modifiers: [],
        status: 'sent' as const,
      })),
    });
    const [a, b, c] = [ticket(), ticket(), ticket()];
    const cols = packColumns([big, a, b, c], 3);
    expect(cols.map((col) => col.map((t) => t.id))).toEqual([[big.id], [a.id, c.id], [b.id]]);
    expect(packColumns([], 4)).toEqual([[], [], [], []]);
  });

  it('groups lines by course', () => {
    const line = (course: number, name: string) => ({
      id: name,
      name,
      quantity: 1,
      course,
      seat: null,
      note: null,
      modifiers: [],
      status: 'sent' as const,
    });
    const groups = byCourse([line(2, 'b'), line(1, 'a'), line(2, 'c')]);
    expect(groups.map(([c, ls]) => [c, ls.map((l) => l.name)])).toEqual([
      [1, ['a']],
      [2, ['b', 'c']],
    ]);
  });
});

describe('labels', () => {
  it('names tickets by table, else takeaway number', () => {
    expect(ticketTitle(ticket({ tableName: 'T5' }))).toBe('T5');
    expect(ticketTitle(ticket({ tableName: null, orderType: 'takeaway', orderNumber: 12 }))).toBe(
      'Takeaway #12',
    );
    expect(ticketSubtitle(ticket({ serverName: 'Marco Rossi' }))).toBe('Marco R. · Dine-in');
    expect(ticketSubtitle(ticket({ serverName: null, orderType: 'takeaway' }))).toBe('Takeaway');
  });

  it('marks online orders with the guest and the pickup time', () => {
    const online = ticket({
      tableName: null,
      orderType: 'takeaway',
      orderNumber: 42,
      online: { guestName: 'Lucia', pickupAt: '2026-12-18T18:45:00Z', pickupLabel: '18:45' },
    });
    expect(ticketTitle(online)).toBe('#42 · Lucia');
    expect(ticketSubtitle(online)).toBe('Online · pickup 18:45');
  });

  it('summarises the board', () => {
    const tickets = [ticket({ minutesAgo: 16 }), ticket({ minutesAgo: 2 })];
    expect(summary({ tickets, averageTicketSeconds: 468 }, NOW)).toBe(
      '2 open tickets · average ticket time 7:48 · 1 over target',
    );
    expect(summary({ tickets: [], averageTicketSeconds: null }, NOW)).toBe(
      '0 open tickets · no tickets bumped yet today · 0 over target',
    );
  });
});

describe('items on a ticket', () => {
  const kitchen = (over: Partial<LineKitchen>): LineKitchen => ({
    preparingAt: null,
    readyAt: null,
    servedAt: null,
    servedByName: null,
    ask: null,
    ...over,
  });
  const ask = (status: KitchenAsk['status']): KitchenAsk => ({
    id: '00000000-0000-7000-8000-0000000000f1',
    reason: 'Sold out',
    at: new Date(NOW).toISOString(),
    byName: 'Pass',
    status,
    answeredAt: null,
    answeredByName: null,
  });
  const line = (id: string, k: Partial<LineKitchen> | null = null, over = {}): KitchenLine => ({
    id,
    name: id,
    quantity: 1,
    course: 1,
    seat: null,
    note: null,
    modifiers: [],
    status: 'sent',
    kitchen: k && kitchen(k),
    ...over,
  });
  const board = (tickets: KitchenTicket[], over: Partial<KitchenBoard> = {}): KitchenBoard => ({
    location: { id: 'l', name: 'Camden', businessName: 'Nonna' },
    courseNames: [],
    stations: [{ id: 'grill', name: 'Grill' }],
    tickets,
    doneToday: 0,
    averageTicketSeconds: null,
    ...over,
  });
  const at = new Date(NOW).toISOString();

  it('shows a tap at once, and its undo, and leaves alone what changed meanwhile', () => {
    const t = ticket({ lines: [line('a'), line('b', { preparingAt: at })] });
    const now = (b: KitchenBoard, id: string) =>
      b.tickets[0]!.lines.find((l) => l.id === id)!.kitchen;
    let b = withStep(board([t]), 'a', { from: 'sent', to: 'preparing' }, at);
    expect(now(b, 'a')).toMatchObject({ preparingAt: at, readyAt: null });
    b = withStep(b, 'b', { from: 'preparing', to: 'ready' }, at);
    expect(now(b, 'b')).toMatchObject({ preparingAt: at, readyAt: at });
    b = withStep(b, 'b', { from: 'ready', to: 'preparing' }, at);
    expect(now(b, 'b')!.readyAt).toBeNull();
    expect(withStep(b, 'b', { from: 'ready', to: 'sent' }, at)).toEqual(b);
  });

  it('knows what Bump makes ready, and what waits for the waiter', () => {
    const t = ticket({
      lines: [
        line('left'),
        line('ready', { readyAt: at }),
        line('asked', { ask: ask('open') }),
        line('kept', { ask: ask('kept') }),
        line('refunded', { ask: ask('refunded') }),
        line('void', null, { status: 'void' }),
      ],
    });
    expect(leftToMake(t).map((l) => l.id)).toEqual(['left', 'kept']);
    expect(waitsForWaiter(t)).toBe(true);
    expect(waitsForWaiter({ lines: [line('x', { ask: ask('kept') })] })).toBe(false);
  });

  it('takes the server’s answer: a ticket that is done leaves the board', () => {
    const [a, b] = [ticket(), ticket()];
    expect(withTicket(board([a, b]), { ...a, status: 'done' }).tickets).toEqual([b]);
    expect(withTicket(board([a, b]), { ...b, tableName: 'New' }).tickets[1]!.tableName).toBe('New');
  });

  it('has a card per station, one for tickets without, and one for all', () => {
    const numbers = [
      { stationId: 'grill', new: 2, preparing: 1, ready: 3, urgent: 1, older: 2 },
      { stationId: null, new: 1, preparing: 0, ready: 0, urgent: 0, older: 0 },
    ];
    expect(stationCards(board([], { numbers }), NOW)).toEqual([
      { value: 'grill', label: 'Grill', new: 2, preparing: 1, ready: 3, urgent: 1, older: 2 },
      { value: 'none', label: 'No station', new: 1, preparing: 0, ready: 0, urgent: 0, older: 0 },
      { value: 'all', label: 'All stations', new: 3, preparing: 1, ready: 3, urgent: 1, older: 2 },
    ]);
  });

  it('counts whole tickets itself when an older Relay sends no numbers', () => {
    const b = board([
      ticket({ stationId: 'grill', minutesAgo: 16 }),
      ticket({ stationId: 'grill' }),
    ]);
    expect(stationCards(b, NOW).map((c) => [c.label, c.new, c.ready, c.urgent])).toEqual([
      ['Grill', 2, 0, 1],
      ['No station', 0, 0, 0],
      ['All stations', 2, 0, 1],
    ]);
  });

  it('finds the ticket of a station that was removed under "No station"', () => {
    const b = arrived(board([ticket({ stationId: 'gone' }), ticket({ stationId: 'grill' })]));
    expect(b.tickets.map((t) => t.stationId)).toEqual([null, 'grill']);
    expect(stationChips(board([]), 'none').map((c) => c.label)).toEqual([
      'All',
      'Grill',
      'No station',
    ]);
  });
});
