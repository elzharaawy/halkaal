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
  byDay,
  byLane,
  elapsedSeconds,
  filterTickets,
  formatElapsed,
  laneOf,
  laneSteps,
  leftToMake,
  onScreen,
  standsOut,
  stationCards,
  stationChips,
  summary,
  ticketSubtitle,
  ticketTitle,
  ticketTone,
  unseenWithoutStation,
  waitsForWaiter,
  withoutTicket,
  withSteps,
  withTicket,
} from './board';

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

  it('is neutral under 10 min, approaching from 10, over target from 15', () => {
    expect(ticketTone(40)).toBe('normal');
    expect(ticketTone(10 * 60 - 1)).toBe('normal');
    expect(ticketTone(10 * 60)).toBe('warn');
    expect(ticketTone(15 * 60)).toBe('late');
  });

  it('stands still once the ticket is finished', () => {
    const t = ticket({ minutesAgo: 20 });
    expect(elapsedSeconds(t, NOW)).toBe(20 * 60);
    const doneAt = new Date(NOW - 12 * 60_000).toISOString();
    expect(elapsedSeconds({ ...t, doneAt }, NOW)).toBe(8 * 60);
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
  it('says how many tickets no kitchen has, unless they are on the screen already', () => {
    const tickets = [ticket({ stationId: 'grill' }), ticket(), ticket()];
    expect(unseenWithoutStation(tickets, 'grill')).toBe(2);
    expect(unseenWithoutStation(tickets, 'all')).toBe(0);
    expect(unseenWithoutStation(tickets, 'none')).toBe(0);
    expect(unseenWithoutStation(tickets.slice(0, 1), 'grill')).toBe(0);
  });
});

describe('tickets of an earlier day', () => {
  const old = ticket({ stationId: 'grill', minutesAgo: 2_000 });
  const made = ticket({
    minutesAgo: 1_990,
    status: 'done',
    doneAt: new Date(NOW - 1_980 * 60_000).toISOString(),
  });
  const today = ticket({ stationId: 'grill', minutesAgo: 16 });
  const board = {
    stations: [{ id: 'grill', name: 'Grill' }],
    tickets: [old, today],
    toBump: [made],
    olderTicketIds: [old.id, made.id],
  };

  it('stay on the screen, apart from those of today', () => {
    const { today: now, older } = byDay(board, onScreen(board));
    expect([now, older]).toEqual([[today], [old, made]]);
    // An older Relay does not say which they are: one list, as before.
    expect(byDay({ olderTicketIds: undefined }, onScreen(board)).today).toHaveLength(3);
  });

  it('are in none of today’s numbers, and can still be found', () => {
    expect(stationChips(board).map((c) => `${c.label} ${c.count}`)).toEqual([
      'All 1',
      'Grill 1',
      // Nobody would find the one without a station otherwise.
      'No station 0',
    ]);
    expect(summary({ ...board, doneToday: 0, averageTicketSeconds: null }, NOW)).toMatchObject({
      open: '1 open ticket',
      over: 1,
    });
  });
});

describe('layout', () => {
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

  it('says Delivery, with the guest’s first name while it is kept', () => {
    const delivery = { tableName: null, orderType: 'delivery', orderNumber: 70 } as const;
    expect(ticketTitle(ticket(delivery))).toBe('Delivery #70');
    expect(ticketSubtitle(ticket({ ...delivery, deliveryName: 'Lucia' }))).toBe(
      'For Lucia · Marco R.',
    );
    expect(ticketSubtitle(ticket(delivery))).toBe('Marco R. · Delivery');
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

  it('summarises the board, finished tickets that wait for the bump included', () => {
    const tickets = [ticket({ minutesAgo: 16 }), ticket({ minutesAgo: 2 })];
    const took = (minutes: number) =>
      ticket({ minutesAgo: 30, doneAt: new Date(NOW - (30 - minutes) * 60_000).toISOString() });
    const toBump = [took(17), took(9)];
    expect(summary({ tickets, toBump, doneToday: 12, averageTicketSeconds: 468 }, NOW)).toEqual({
      open: '4 open tickets',
      today: '12 finished today · average 7:48',
      over: 2,
    });
    expect(
      summary(
        { tickets: tickets.slice(1), toBump: [], doneToday: 0, averageTicketSeconds: null },
        NOW,
      ),
    ).toEqual({ open: '1 open ticket', today: 'No tickets bumped yet today', over: 0 });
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
    let b = withSteps(board([t]), [{ lineId: 'a', from: 'sent', to: 'preparing' }], at);
    expect(now(b, 'a')).toMatchObject({ preparingAt: at, readyAt: null });
    b = withSteps(b, [{ lineId: 'b', from: 'preparing', to: 'ready' }], at);
    expect(now(b, 'b')).toMatchObject({ preparingAt: at, readyAt: at });
    b = withSteps(b, [{ lineId: 'b', from: 'ready', to: 'preparing' }], at);
    expect(now(b, 'b')!.readyAt).toBeNull();
    expect(withSteps(b, [{ lineId: 'b', from: 'ready', to: 'sent' }], at)).toEqual(b);
  });

  it('puts each ticket in the lane that fits', () => {
    const made = { preparingAt: at, readyAt: at };
    const lane = (...lines: KitchenLine[]) => laneOf({ status: 'new', lines });
    expect(lane(line('a'), line('b'))).toBe('start');
    expect(lane(line('a'), line('b', { preparingAt: at }))).toBe('cooking');
    expect(lane(line('a'), line('b', made))).toBe('cooking');
    expect(lane(line('a', made), line('b', { readyAt: at }))).toBe('finish');
    // What was voided does not count, whatever it was.
    expect(lane(line('a'), line('b', { preparingAt: at }, { status: 'void' }))).toBe('start');
    expect(lane(line('a', made), line('b', null, { status: 'void' }))).toBe('finish');
    // A question to the waiter keeps it in the middle, also when nothing else is left.
    expect(lane(line('a', { ask: ask('open') }))).toBe('cooking');
    expect(lane(line('a', made), line('b', { ask: ask('open') }))).toBe('cooking');
    expect(lane(line('a'), line('b', { ask: ask('kept') }))).toBe('start');
    // Served in part: the rest still waits to be bumped.
    expect(lane(line('a', { ...made, servedAt: at }), line('b', made))).toBe('finish');
    const tickets = [
      ticket({ minutesAgo: 3, lines: [line('x')] }),
      ticket({ minutesAgo: 9, lines: [line('y')] }),
      ticket({ minutesAgo: 1, lines: [line('z', { preparingAt: at })] }),
    ];
    const lanes = byLane(onScreen(board(tickets)));
    expect(lanes.start.map((t) => t.lines[0]!.id)).toEqual(['y', 'x']);
    expect([lanes.cooking.length, lanes.finish.length]).toEqual([1, 0]);
  });

  it('moves a ticket on with one button: what each item was on the screen goes along', () => {
    const t = ticket({
      lines: [
        line('new'),
        line('busy', { preparingAt: at }),
        line('made', { readyAt: at }),
        line('asked', { ask: ask('open') }),
        line('off', null, { status: 'void' }),
      ],
    });
    expect(laneSteps(t, 'preparing')).toEqual([{ lineId: 'new', from: 'sent', to: 'preparing' }]);
    expect(laneSteps(t, 'ready')).toEqual([
      { lineId: 'new', from: 'sent', to: 'ready' },
      { lineId: 'busy', from: 'preparing', to: 'ready' },
    ]);
    const plain = ticket({ lines: [line('a'), line('b')] });
    let b = withSteps(board([plain]), laneSteps(plain, 'preparing'), at);
    expect(laneOf(b.tickets[0]!)).toBe('cooking');
    b = withSteps(b, laneSteps(b.tickets[0]!, 'ready'), at);
    expect([b.tickets, b.toBump!.map((x) => [x.id, x.status, x.doneAt])]).toEqual([
      [],
      [[plain.id, 'done', at]],
    ]);
    // An undo sends it back; the bump takes it off.
    const back = withSteps(b, [{ lineId: 'a', from: 'ready', to: 'preparing' }], at);
    expect([laneOf(back.tickets[0]!), back.tickets[0]!.doneAt, back.toBump]).toEqual([
      'cooking',
      null,
      [],
    ]);
    expect(onScreen(withoutTicket(b, plain.id))).toEqual([]);
  });

  it('says how far an item is where its card does not', () => {
    const started = line('a', { preparingAt: at });
    const ready = line('b', { readyAt: at });
    expect([standsOut('cooking', started), standsOut('cooking', ready)]).toEqual([false, true]);
    expect([standsOut('finish', ready), standsOut('start', line('c'))]).toEqual([false, false]);
    expect(standsOut('cooking', line('d'))).toBe(true);
    expect(standsOut('finish', line('e', { readyAt: at, servedAt: at }))).toBe(true);
    expect(standsOut('cooking', line('f', null, { status: 'void' }))).toBe(false);
  });

  it('knows what is left to make, and what waits for the waiter', () => {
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

  it('takes the server’s answer: finished waits for the bump, bumped leaves, recalled comes back', () => {
    const [a, b] = [ticket(), ticket()];
    const done: KitchenTicket = { ...a, status: 'done', doneAt: at, bumpedAt: null };
    const finished = withTicket(board([a, b]), done);
    expect([finished.tickets, finished.toBump]).toEqual([[b], [done]]);
    const bumped = withTicket(finished, { ...done, bumpedAt: at });
    expect([bumped.tickets, bumped.toBump]).toEqual([[b], []]);
    expect(withTicket(bumped, done).toBump).toEqual([done]);
    // A server from before the bump was kept knows done only: off the screen, as it was.
    expect(onScreen(withTicket(board([a, b]), { ...a, status: 'done' }))).toEqual([b]);
    expect(
      onScreen(withTicket(board([a, b]), { ...b, tableName: 'New' })).map((t) => t.tableName),
    ).toEqual([a.tableName, 'New']);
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
    const b = arrived(
      board([ticket({ stationId: 'gone' }), ticket({ stationId: 'grill' })], {
        toBump: [ticket({ stationId: 'gone', status: 'done' })],
      }),
    );
    expect(b.tickets.map((t) => t.stationId)).toEqual([null, 'grill']);
    // Finished ones count too: somebody has to take them off the screen.
    expect(stationChips(b).map((c) => `${c.label} ${c.count}`)).toEqual([
      'All 3',
      'Grill 1',
      'No station 2',
    ]);
    expect(stationChips(board([]), 'none').map((c) => c.label)).toEqual([
      'All',
      'Grill',
      'No station',
    ]);
  });
});
