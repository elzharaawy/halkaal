import type { KitchenBoard, KitchenLine, KitchenTicket, LineKitchen } from '@tably/domain';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stationChips, withSteps, withoutTicket, type StationFilter } from './board';
import { StationChips } from './stations';
import { useKitchen, type KitchenOptions, type KitchenServer } from './use-kitchen';
import { KitchenView, type KitchenViewProps } from './view';

// The kitchen as both apps draw it: the kitchen screen and HQ's pages differ only in what they pass in here.

const NOW = Date.parse('2026-12-18T14:06:00Z');
const GRILL = { id: 'grill', name: 'Grill' };
const NOTHING: LineKitchen = {
  preparingAt: null,
  readyAt: null,
  servedAt: null,
  servedByName: null,
  ask: null,
};
const line = (name: string, kitchen: Partial<LineKitchen> = {}): KitchenLine => ({
  id: name,
  name,
  quantity: 2,
  course: 1,
  seat: null,
  note: null,
  modifiers: [],
  status: 'sent',
  kitchen: { ...NOTHING, ...kitchen },
});
const ticket = (
  tableName: string,
  minutesAgo: number,
  lines: KitchenLine[],
  over: Partial<KitchenTicket> = {},
): KitchenTicket => ({
  id: `ticket-${tableName}`,
  orderId: `order-${tableName}`,
  orderNumber: 40 + tableName.length,
  orderType: 'dine_in',
  tableName,
  serverName: 'Marco Rossi',
  stationId: 'grill',
  status: 'new',
  sentAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
  doneAt: null,
  bumpedAt: null,
  lines,
  online: null,
  ...over,
});
const boardOf = (tickets: KitchenTicket[], over: Partial<KitchenBoard> = {}): KitchenBoard => ({
  now: new Date(NOW).toISOString(),
  location: { id: 'l', name: 'Camden', businessName: 'Nonna', timezone: 'America/New_York' },
  courseNames: ['Starters'],
  stations: [GRILL, { id: 'bar', name: 'Bar' }],
  tickets: tickets.filter((t) => t.status !== 'done'),
  toBump: tickets.filter((t) => t.status === 'done'),
  olderTicketIds: [],
  doneToday: 0,
  averageTicketSeconds: null,
  ...over,
});

/** A server in memory. `answer` holds its changes back until the test lets them through. */
function kitchenOf(first: KitchenBoard, { asks = false } = {}) {
  let board = first;
  const calls: unknown[] = [];
  let gate: Promise<void> = Promise.resolve();
  const at = new Date(NOW).toISOString();
  const made = async (id: string | null, change: () => void, ...call: unknown[]) => {
    calls.push(call);
    await gate;
    change();
    if (asks) return null;
    return [...board.tickets, ...board.toBump!].find((t) => t.id === id) ?? ({} as KitchenTicket);
  };
  const server: KitchenServer = {
    board: () => Promise.resolve(board),
    steps: (id, steps) =>
      made(id, () => asks || (board = withSteps(board, steps, at)), 'steps', id, steps),
    step: (id, lineId, step) =>
      made(
        id,
        () => asks || (board = withSteps(board, [{ lineId, ...step }], at)),
        'step',
        lineId,
        step.to,
      ),
    bump: (id) => made(id, () => asks || (board = withoutTicket(board, id)), 'bump', id),
    recall: () => made(null, () => undefined, 'recall'),
    cantMake: (id, lineId, ask) => made(id, () => undefined, 'cantMake', lineId, ask),
    canMake: (id, lineId, askId) => made(id, () => undefined, 'canMake', lineId, askId),
    says: (e) => (e instanceof Error ? e.message : null),
  };
  return {
    server,
    calls,
    set: (b: KitchenBoard) => (board = b),
    hold: () => {
      let open = () => {};
      gate = new Promise((done) => (open = () => done()));
      return () => open();
    },
  };
}

function Screen({
  server,
  options,
  ...view
}: {
  server: KitchenServer;
  options?: Partial<KitchenOptions<KitchenBoard>>;
} & Partial<KitchenViewProps>) {
  const kitchen = useKitchen(server, options ?? {});
  const [station, setStation] = useState<StationFilter | null>('all');
  if (!kitchen.board) return null;
  return (
    <>
      <StationChips
        chips={stationChips(kitchen.board)}
        open={station ?? 'all'}
        onOpen={setStation}
      />
      <KitchenView
        kitchen={kitchen}
        station={station}
        onStation={setStation}
        frame="screen"
        {...view}
      />
    </>
  );
}

/** Lets what was promised happen, with the clock standing still. */
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const show = async (ui: React.ReactElement) => {
  render(ui);
  await settle();
};
const lane = (name: string) => screen.getByRole('region', { name });
const card = (title: string) => screen.getByRole('article', { name: `Ticket ${title}` });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the board', () => {
  it('moves a ticket through the three lanes at once, and tells the server what it showed', async () => {
    const k = kitchenOf(boardOf([ticket('T4', 5, [line('Lasagne')])]));
    await show(<Screen server={k.server} />);
    const answer = k.hold();
    fireEvent.click(button('Start cooking: T4'));
    await settle();
    expect(within(lane('Cooking')).getByRole('article', { name: 'Ticket T4' })).toBeTruthy();
    // The next tap does not wait for the network either, and is sent after the first.
    fireEvent.click(button('Finish cooking: T4'));
    await settle();
    expect(within(lane('Finish')).getByRole('article', { name: 'Ticket T4' })).toBeTruthy();
    expect(k.calls).toHaveLength(1);
    answer();
    await settle();
    fireEvent.click(button('Bump ticket: T4'));
    await settle();
    expect(screen.queryByRole('article')).toBeNull();
    expect(k.calls).toEqual([
      ['steps', 'ticket-T4', [{ lineId: 'Lasagne', from: 'sent', to: 'preparing' }]],
      ['steps', 'ticket-T4', [{ lineId: 'Lasagne', from: 'preparing', to: 'ready' }]],
      ['bump', 'ticket-T4'],
    ]);
  });

  it('says why a tap was refused, and shows what is so', async () => {
    const k = kitchenOf(boardOf([ticket('T4', 5, [line('Lasagne')])]));
    k.server.steps = () => Promise.reject(new Error('That bill was paid'));
    await show(<Screen server={k.server} />);
    fireEvent.click(button('Start cooking: T4'));
    await settle();
    expect(screen.getByRole('status').textContent).toBe('That bill was paid');
    expect(within(lane('Start cooking')).getByRole('article', { name: 'Ticket T4' })).toBeTruthy();
  });

  it('keeps tickets of an earlier day apart, with their day and without a timer', async () => {
    const old = ticket('Bar 1', 3_000, [line('Negroni')]);
    const k = kitchenOf(
      boardOf([ticket('T4', 16, [line('Lasagne')]), old], { olderTicketIds: [old.id] }),
    );
    await show(<Screen server={k.server} />);
    const start = lane('Start cooking');
    expect(within(start).getByRole('heading', { name: 'From earlier days · 1' })).toBeTruthy();
    // Those of today first.
    expect(
      within(start)
        .getAllByRole('article')
        .map((a) => a.getAttribute('aria-label')),
    ).toEqual(['Ticket T4', 'Ticket Bar 1']);
    expect(card('Bar 1').textContent).toContain('Dec 16');
    expect(within(card('Bar 1')).queryByLabelText(/^Waiting/)).toBeNull();
    expect(within(card('T4')).getByLabelText('Waiting 16:00')).toBeTruthy();
    expect(start.textContent).toContain('1 ticket');
    expect(screen.getByText('Showing 1 kitchen ticket · 1 from an earlier day')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('1 open ticket');
    // It can still be finished and taken off.
    expect(button('Start cooking: Bar 1').disabled).toBe(false);
  });

  it('shows only, without a button that does nothing, to somebody who may not tap', async () => {
    const k = kitchenOf(
      boardOf([
        ticket('T4', 5, [line('Lasagne', { preparingAt: 'x' }), line('Soup')]),
        ticket('T5', 5, [
          line('Pie', {
            ask: {
              id: 'ask',
              reason: 'Sold out',
              at: 'x',
              byName: 'Pass',
              status: 'open',
              answeredAt: null,
              answeredByName: null,
            },
          }),
        ]),
      ]),
    );
    await show(<Screen server={k.server} readOnly />);
    expect(within(card('T4')).queryAllByRole('button')).toEqual([]);
    expect(within(card('T5')).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Recall last bumped' })).toBeNull();
    expect(screen.queryByRole('button', { name: '86 an item' })).toBeNull();
    // How far each item is stands there all the same.
    expect(card('T4').textContent).toContain('Sent');
    expect(card('T5').textContent).toContain('Can’t make: Sold out. Waiting for the waiter');
    // The stations are to look at, so they stay.
    expect(button(/^Grill/)).toBeTruthy();
  });

  it('keeps its buttons and blocks them while the line is down', async () => {
    const k = kitchenOf(boardOf([ticket('T4', 5, [line('Lasagne')])]));
    await show(<Screen server={k.server} cutOff="No connection." />);
    expect(screen.getByRole('alert').textContent).toBe('No connection.');
    expect(button('Start cooking: T4').disabled).toBe(true);
    expect(button('Recall last bumped').disabled).toBe(true);
  });
});

describe('a venue whose Relay makes the change', () => {
  it('says that a tap is on its way, and shows nothing that has not happened', async () => {
    const t = ticket('T4', 5, [line('Lasagne')]);
    const k = kitchenOf(boardOf([t]), { asks: true });
    const waiting = new Set<string | null>();
    const view = (
      <Screen
        server={k.server}
        options={{ atOnce: () => false }}
        tap={(id) => ({ waiting: waiting.has(id), problem: null })}
      />
    );
    const { rerender } = render(view);
    await settle();
    const answer = k.hold();
    fireEvent.click(button('Start cooking: T4'));
    await settle();
    const big = within(card('T4')).getByRole<HTMLButtonElement>('button', {
      name: 'Sending to the kitchen: T4',
    });
    expect([big.textContent, big.disabled]).toEqual(['Sending to the kitchen…', true]);
    expect(within(lane('Start cooking')).getByRole('article', { name: 'Ticket T4' })).toBeTruthy();
    // Nothing else can be tapped on it meanwhile.
    for (const b of within(card('T4')).getAllByRole<HTMLButtonElement>('button'))
      expect(b.disabled).toBe(true);
    // The request got there; the board says that the Relay has yet to do it.
    waiting.add('ticket-T4');
    answer();
    await settle();
    expect(button('Sending to the kitchen: T4').disabled).toBe(true);
    // The Relay did it.
    waiting.clear();
    k.set(boardOf([ticket('T4', 5, [line('Lasagne', { preparingAt: 'x' })])]));
    rerender(view);
    await settle(5_000);
    expect(within(lane('Cooking')).getByRole('article', { name: 'Ticket T4' })).toBeTruthy();
    expect(button('Finish cooking: T4').disabled).toBe(false);
  });

  it('says on the ticket why the Relay did not do it', async () => {
    const k = kitchenOf(boardOf([ticket('T4', 5, [line('Lasagne')])]));
    await show(
      <Screen
        server={k.server}
        tap={(id) => ({ waiting: false, problem: id ? 'The Relay did not answer in time.' : null })}
      />,
    );
    expect(within(card('T4')).getByRole('alert').textContent).toBe(
      'The Relay did not answer in time.',
    );
  });
});

describe('the compact list', () => {
  it('has the same lanes, words and order; the order number and the station instead of item buttons', async () => {
    const k = kitchenOf(
      boardOf([
        ticket('T4', 5, [line('Lasagne'), line('Soup')]),
        ticket('T55', 9, [line('Pie', { preparingAt: 'x' })]),
      ]),
    );
    await show(<Screen server={k.server} compact />);
    expect(within(card('T4')).getAllByRole('button')).toHaveLength(1);
    expect(button('Start cooking: T4')).toBeTruthy();
    expect(button('Finish cooking: T55')).toBeTruthy();
    expect(card('T4').textContent).toContain('#42 · Grill');
  });
});

describe('selling out', () => {
  const ask = async (props: Partial<KitchenViewProps>) => {
    const k = kitchenOf(boardOf([ticket('T4', 5, [line('Lasagne')])]));
    await show(<Screen server={k.server} {...props} />);
    fireEvent.click(button('Can’t make this: Lasagne'));
    return k;
  };
  const items = { load: () => Promise.resolve([]), save: () => Promise.resolve() };

  it('offers to mark it sold out to whoever may, and asks without it for anybody else', async () => {
    const may = await ask({ items });
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    fireEvent.click(button('Tell the waiter'));
    await settle();
    expect(may.calls[0]).toMatchObject(['cantMake', 'Lasagne', { soldOut: true }]);
    cleanup();
    const mayNot = await ask({ items: null });
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(button('Tell the waiter'));
    await settle();
    expect(mayNot.calls[0]).toMatchObject(['cantMake', 'Lasagne', { soldOut: false }]);
    expect(screen.queryByRole('button', { name: '86 an item' })).toBeNull();
  });

  it('marks an item sold out and back on', async () => {
    const pizza = { id: 'p', name: 'Pizza', categoryName: 'Mains', isAvailable: true };
    const saved: unknown[] = [];
    await ask({
      items: {
        load: () => Promise.resolve([pizza]),
        save: (item, isAvailable) => Promise.resolve(void saved.push([item.id, isAvailable])),
      },
    });
    fireEvent.click(button('Cancel'));
    fireEvent.click(button('86 an item'));
    await settle();
    const tile = () => button(/^Pizza/);
    fireEvent.click(tile());
    await settle();
    expect(tile().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(tile());
    await settle();
    expect([tile().getAttribute('aria-pressed'), saved]).toEqual([
      'false',
      [
        ['p', false],
        ['p', true],
      ],
    ]);
  });
});
