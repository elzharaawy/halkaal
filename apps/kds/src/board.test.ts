import type { KitchenTicket } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import {
  byCourse,
  filterTickets,
  formatElapsed,
  packColumns,
  stationChips,
  summary,
  ticketSubtitle,
  ticketTitle,
  ticketTone,
  unseenWithoutStation,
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
    expect(chosenStation.get()).toBe('all');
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
