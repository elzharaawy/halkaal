import { nextStep, undoStep, voidApproval, type LineKitchen } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type PosError } from './errors';
import {
  askForVoid,
  askItem,
  bumpedAtOf,
  bumpItems,
  canRecall,
  fillBumped,
  hqItems,
  keepItem,
  kitchenAlertsOf,
  kitchenOf,
  refundedAsks,
  serveItems,
  settleTicket,
  stationNumbers,
  stepItem,
  stepItems,
  stillWaits,
  voidedKitchen,
  waitsForBump,
  withdrawAsk,
  withKitchen,
  type AlertOrder,
  type CountedTicket,
  type KitchenLineRecord,
  type KitchenTicketTimes,
} from './kitchen';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 31, 18, minute)).toISOString();
const line = (id: string, kitchen: Partial<LineKitchen> | null = null): KitchenLineRecord => ({
  id,
  status: 'sent',
  ticketId: 't1',
  sentAt: at(0),
  kitchen: kitchen && {
    preparingAt: null,
    readyAt: null,
    servedAt: null,
    servedByName: null,
    ask: null,
    ...kitchen,
  },
});
const voided = (l: KitchenLineRecord): KitchenLineRecord => ({ ...l, status: 'void' });
const code = (act: () => unknown) => {
  try {
    act();
  } catch (e) {
    return (e as PosError).code;
  }
  return null;
};
const asked = (id: string, askId = 'ask-1') =>
  line(id, askItem(line(id), { id: askId, reason: 'Sold out' }, 'Pass', at(1)));

describe('one item in the kitchen', () => {
  it('goes from sent to preparing to ready, and back the way it came', () => {
    let l = line('a');
    const tap = (minute: number) =>
      (l = { ...l, kitchen: stepItem(l, nextStep(kitchenState(l))!, at(minute)) });
    const kitchenState = (x: KitchenLineRecord) =>
      x.kitchen?.readyAt ? 'ready' : x.kitchen?.preparingAt ? 'preparing' : 'sent';
    tap(1);
    expect(kitchenOf(l)).toMatchObject({ preparingAt: at(1), readyAt: null });
    tap(5);
    expect(kitchenOf(l)).toMatchObject({ preparingAt: at(1), readyAt: at(5) });
    expect(nextStep('ready')).toBeNull();
    l = { ...l, kitchen: stepItem(l, undoStep(l)!, at(6)) };
    expect(kitchenOf(l)).toMatchObject({ preparingAt: at(1), readyAt: null });
    l = { ...l, kitchen: stepItem(l, undoStep(l)!, at(6)) };
    expect(kitchenOf(l)).toMatchObject({ preparingAt: null, readyAt: null });
    expect(undoStep(l)).toBeNull();
  });

  it('changes once when two screens tap it, and never when it is cancelled or asked about', () => {
    const l = line('a', { preparingAt: at(1) });
    expect(stepItem(l, { from: 'sent', to: 'preparing' }, at(2))).toBeNull();
    // Served: the kitchen has it no longer.
    const served = line('a', { readyAt: at(2), servedAt: at(3), servedByName: 'Sam' });
    expect(stepItem(served, { from: 'ready', to: 'sent' }, at(4))).toBeNull();
    expect(code(() => stepItem(voided(line('a')), { from: 'sent', to: 'preparing' }, at(2)))).toBe(
      'LINE_VOID',
    );
    expect(code(() => stepItem(asked('a'), { from: 'sent', to: 'preparing' }, at(2)))).toBe(
      'ASK_OPEN',
    );
  });
});

describe('a ticket', () => {
  it('is done when nothing on it is left to make, at the time of its last item', () => {
    const a = line('a', { readyAt: at(9) });
    const b = line('b', { readyAt: at(4) });
    expect(settleTicket([a, b])).toEqual({ status: 'done', doneAt: at(9) });
    expect(settleTicket([a, line('b')])).toEqual({ status: 'new', doneAt: null });
    // The last item left is voided.
    expect(settleTicket([a, voided(line('b'))])).toEqual({ status: 'done', doneAt: at(9) });
    // Everything was voided: the kitchen made nothing.
    expect(settleTicket([voided(line('a'))])).toEqual({ status: 'done', doneAt: null });
    expect(settleTicket([a, asked('b')]).status).toBe('new');
  });

  it('bumps what is left, but not what the waiter has to answer about', () => {
    const lines = [line('a', { readyAt: at(1) }), line('b'), voided(line('c')), asked('d')];
    const changes = bumpItems(lines, at(5));
    expect([...changes.keys()]).toEqual(['b']);
    expect(settleTicket(withKitchen(lines, changes)).status).toBe('new');
  });

  it('waits on the kitchen screen until it is bumped, and only for food somebody still has to fetch', () => {
    const now = new Date(at(30));
    const done: KitchenTicketTimes = { status: 'done', doneAt: at(9), bumpedAt: null };
    const open = { status: 'open' };
    const ready = line('a', { readyAt: at(9) });
    const served = line('b', { readyAt: at(9), servedAt: at(10), servedByName: 'Sam' });
    expect(waitsForBump(done, open, [ready, served], now)).toBe(true);
    // Paid before it was fetched: the food still stands there.
    expect(waitsForBump(done, { status: 'paid' }, [ready], now)).toBe(true);
    expect(waitsForBump({ ...done, bumpedAt: at(10) }, open, [ready], now)).toBe(false);
    expect(waitsForBump({ status: 'new', doneAt: null, bumpedAt: null }, open, [], now)).toBe(
      false,
    );
    expect(waitsForBump(done, { status: 'void' }, [ready], now)).toBe(false);
    expect(waitsForBump(done, open, [served], now)).toBe(false);
    expect(waitsForBump(done, open, [voided(ready), served], now)).toBe(false);
    // Nobody fetches yesterday's food.
    const tomorrow = new Date(now.getTime() + 24 * 3_600_000);
    expect(waitsForBump(done, open, [ready], tomorrow)).toBe(false);
  });

  it('comes back after a bump as it was, unless it was served completely', () => {
    const now = new Date(at(30));
    const bumped: KitchenTicketTimes = { status: 'done', doneAt: at(9), bumpedAt: at(10) };
    const open = { status: 'open' };
    const ready = line('a', { readyAt: at(9) });
    const served = line('b', { readyAt: at(9), servedAt: at(10), servedByName: 'Sam' });
    expect(canRecall(bumped, open, [ready, served], now)).toBe(true);
    expect(canRecall(bumped, open, [served], now)).toBe(false);
    // It was never bumped: it is on the screen.
    expect(canRecall({ ...bumped, bumpedAt: null }, open, [ready], now)).toBe(false);
    // Bumped before items had a state.
    expect(canRecall(bumped, open, [line('c', { readyAt: at(9), servedAt: at(9) })], now)).toBe(
      false,
    );
  });

  it('of a Relay that knows no bump beside "done" counts as bumped', () => {
    expect(bumpedAtOf({ status: 'done', doneAt: at(9) })).toBe(at(9));
    expect(bumpedAtOf({ status: 'done', doneAt: at(9), bumpedAt: null })).toBeNull();
    expect(bumpedAtOf({ status: 'done', doneAt: at(9), bumpedAt: at(11) })).toBe(at(11));
    expect(bumpedAtOf({ status: 'new', doneAt: null })).toBeNull();
    // Everything on it was voided: it has no time, and nothing waits.
    expect(bumpedAtOf({ status: 'done', doneAt: null })).toBeNull();
  });

  it('follows a Relay that knows only whole tickets', () => {
    const lines = [line('a', { preparingAt: at(1) }), line('b')];
    const done = withKitchen(lines, fillBumped(lines, { status: 'done', doneAt: at(7) }));
    expect(done.map((l) => l.kitchen!.readyAt)).toEqual([at(7), at(7)]);
    expect(
      withKitchen(done, fillBumped(done, { status: 'new', doneAt: null })).map(
        (l) => l.kitchen!.readyAt,
      ),
    ).toEqual([null, null]);
  });

  it('is done exactly when every item that counts is ready, whatever was tapped', () => {
    const state = fc.record({
      off: fc.boolean(),
      ready: fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
    });
    fc.assert(
      fc.property(fc.array(state, { minLength: 1, maxLength: 8 }), (items) => {
        const lines = items.map((i, n) => {
          const l = line(`l${n}`, i.ready ? { readyAt: at(i.ready) } : null);
          return i.off ? voided(l) : l;
        });
        const { status } = settleTicket(lines);
        const left = items.filter((i) => !i.off && !i.ready);
        expect(status).toBe(left.length ? 'new' : 'done');
        const bumped = withKitchen(lines, bumpItems(lines, at(59)));
        expect(settleTicket(bumped).status).toBe('done');
        // One button or the other: every ticket is somewhere, and nothing waits twice.
        const ticket = { ...settleTicket(bumped), bumpedAt: null };
        expect(waitsForBump(ticket, { status: 'open' }, bumped, new Date(at(59)))).toBe(
          items.some((i) => !i.off),
        );
      }),
    );
  });
});

describe('"Can\'t make this"', () => {
  it('asks once, and is answered once', () => {
    const l = asked('a');
    expect(l.kitchen!.ask).toMatchObject({ status: 'open', byName: 'Pass', reason: 'Sold out' });
    // Sent twice: the same request.
    expect(askItem(l, { id: 'ask-1', reason: 'Sold out' }, 'Pass', at(2))).toBeNull();
    expect(code(() => askItem(l, { id: 'ask-2', reason: 'x' }, 'Pass', at(2)))).toBe('ASK_OPEN');
    const kept = line('a', keepItem(l, 'ask-1', 'Sam', at(3)));
    expect(kept.kitchen!.ask).toMatchObject({ status: 'kept', answeredByName: 'Sam' });
    expect(keepItem(kept, 'ask-1', 'Nora', at(4))).toBeNull();
    expect(code(() => withdrawAsk(kept, 'ask-1', 'Pass', at(4)))).toBe('ASK_ANSWERED');
    expect(code(() => askForVoid(kept, 'ask-1'))).toBe('ASK_ANSWERED');
    // It may be asked again, and the new request is the one that counts.
    const again = line('a', askItem(kept, { id: 'ask-2', reason: 'Burnt' }, 'Pass', at(5)));
    expect(code(() => askForVoid(again, 'ask-1'))).toBe('ASK_ANSWERED');
    expect(askForVoid(again, 'ask-2')).toMatchObject({ reason: 'Burnt' });
    const back = line('a', withdrawAsk(again, 'ask-2', 'Pass', at(6)));
    expect(code(() => keepItem(back, 'ask-2', 'Sam', at(7)))).toBe('ASK_ANSWERED');
  });

  it('is not for an item that is ready or cancelled', () => {
    expect(
      code(() => askItem(line('a', { readyAt: at(1) }), { id: 'x', reason: 'x' }, 'Pass', at(2))),
    ).toBe('ITEM_READY');
    expect(code(() => askItem(voided(line('a')), { id: 'x', reason: 'x' }, 'P', at(2)))).toBe(
      'LINE_VOID',
    );
  });

  it('stands for the PIN of its own item only while it is open; a void answers it', () => {
    const l = asked('a');
    expect(askForVoid(l, 'ask-1')).toMatchObject({ byName: 'Pass' });
    expect(code(() => askForVoid(line('b'), 'ask-1'))).toBe('ASK_ANSWERED');
    const off = { ...voided(l), kitchen: voidedKitchen(l, 'Sam', at(2)) };
    expect(off.kitchen!.ask).toMatchObject({ status: 'voided', answeredByName: 'Sam' });
    expect(askForVoid(off, 'ask-1')).toBeNull();
    // Without a request nothing is added.
    expect(voidedKitchen(line('b'), 'Sam', at(2))).toBeNull();
    expect(voidApproval({ approvedByName: null, askedByName: 'Pass' })).toBe(
      'Asked by the kitchen (Pass)',
    );
  });

  it('ends when a paid item’s money was given back in full', () => {
    const l = { ...asked('a'), quantity: 2 };
    expect(refundedAsks([l], new Map([['a', 1]]), 'Mia', at(9)).size).toBe(0);
    const [[, k]] = [...refundedAsks([l], new Map([['a', 2]]), 'Mia', at(9))] as [
      [string, LineKitchen],
    ];
    expect(k.ask).toMatchObject({ status: 'refunded', answeredByName: 'Mia' });
    expect(settleTicket([{ ...l, kitchen: k }]).status).toBe('done');
  });
});

describe('served', () => {
  const lines = [
    line('a', { readyAt: at(3) }),
    line('b', { readyAt: at(4), servedAt: at(5), servedByName: 'Sam' }),
    line('c', { preparingAt: at(1) }),
  ];
  it('is for ready items: one, or all of them, and can be taken back', () => {
    expect([...serveItems(lines, { served: true }, 'Nora', at(6)).entries()]).toEqual([
      ['a', { ...kitchenOf(lines[0]!), servedAt: at(6), servedByName: 'Nora' }],
    ]);
    // Served by somebody already: it keeps their name.
    expect(serveItems(lines, { served: true, lineIds: ['b'] }, 'Nora', at(6)).size).toBe(0);
    expect(code(() => serveItems(lines, { served: true, lineIds: ['c'] }, 'N', at(6)))).toBe(
      'NOT_READY',
    );
    const back = serveItems(lines, { served: false, lineIds: ['a', 'b', 'c'] }, 'Nora', at(6));
    expect([...back.keys()]).toEqual(['b']);
    expect(back.get('b')).toMatchObject({ readyAt: at(4), servedAt: null, servedByName: null });
  });
});

describe('a button on a ticket in HQ', () => {
  const ready = { from: 'preparing', to: 'ready' } as const;

  it('takes every item its step, and leaves one that another screen changed as it is', () => {
    const lines = [line('a'), line('b', { preparingAt: at(1) }), line('c', { readyAt: at(2) })];
    const out = stepItems(
      lines,
      [
        { lineId: 'a', from: 'sent', to: 'ready' },
        { lineId: 'b', ...ready },
        { lineId: 'c', ...ready },
      ],
      at(5),
    );
    expect([...out.keys()]).toEqual(['a', 'b']);
    // Like a bump: brought back, it is sent again, not half made.
    expect(out.get('a')).toMatchObject({ preparingAt: null, readyAt: at(5) });
    expect(out.get('b')).toMatchObject({ preparingAt: at(1), readyAt: at(5) });
  });

  it('does all of it or nothing', () => {
    const start = { from: 'sent', to: 'preparing' } as const;
    const steps = (id: string) => [
      { lineId: 'a', ...start },
      { lineId: id, ...start },
    ];
    expect(code(() => stepItems([line('a'), asked('b')], steps('b'), at(5)))).toBe('ASK_OPEN');
    expect(code(() => stepItems([line('a'), voided(line('b'))], steps('b'), at(5)))).toBe(
      'LINE_VOID',
    );
    expect(code(() => stepItems([line('a')], steps('gone'), at(5)))).toBe('ITEM_MOVED');
  });

  it('serves by the same rules as the till', () => {
    const lines = [line('a'), asked('b'), line('c', { readyAt: at(2) })];
    expect([...hqItems({ action: 'served', steps: null }, lines, 'Olivia', at(5))]).toEqual([
      ['c', expect.objectContaining({ servedAt: at(5), servedByName: 'Olivia' })],
    ]);
  });

  it('taps one item, takes it back, asks the waiter and takes that back, as the kitchen screen does', () => {
    const steps = (...all: NonNullable<Parameters<typeof hqItems>[0]['steps']>) => ({
      action: 'steps' as const,
      steps: all,
    });
    const tap = (l: KitchenLineRecord, ...all: Parameters<typeof steps>) =>
      hqItems(steps(...all), [l], 'Olivia', at(5)).get('a');
    const ready = line('a', { preparingAt: at(1), readyAt: at(2) });
    for (const [l, from, to] of [
      [line('a'), 'sent', 'preparing'],
      [line('a', { preparingAt: at(1) }), 'preparing', 'ready'],
      [ready, 'ready', 'preparing'],
      [line('a', { preparingAt: at(1) }), 'preparing', 'sent'],
      [line('a', { readyAt: at(1) }), 'ready', 'sent'],
      // Another screen was first.
      [ready, 'sent', 'preparing'],
    ] as const)
      expect(tap(l, { lineId: 'a', from, to }) ?? null).toEqual(stepItem(l, { from, to }, at(5)));

    const ask = { id: 'ask-9', reason: 'No bread', soldOut: false };
    const open = tap(line('a'), { lineId: 'a', ask });
    expect(open).toEqual(askItem(line('a'), ask, 'Olivia', at(5)));
    expect(tap(line('a', open), { lineId: 'a', ask })).toBeUndefined();
    expect(tap(line('a', open), { lineId: 'a', withdraw: 'ask-9' })!.ask).toMatchObject({
      status: 'withdrawn',
      answeredByName: 'Olivia',
    });
    expect(code(() => tap(ready, { lineId: 'a', ask }))).toBe('ITEM_READY');
    expect(code(() => tap(line('a'), { lineId: 'gone', ask }))).toBe('ITEM_MOVED');
  });

  it('knows food that waits from food that was eaten before its bill was paid', () => {
    expect(stillWaits({ status: 'open', closedAt: null }, at(5))).toBe(true);
    expect(stillWaits({ status: 'paid', closedAt: at(4) }, at(5))).toBe(true);
    expect(stillWaits({ status: 'paid', closedAt: at(6) }, at(5))).toBe(false);
    expect(stillWaits({ status: 'void', closedAt: at(4) }, at(5))).toBe(false);
  });
});

describe('what the till is told', () => {
  const order = (over: Partial<AlertOrder>): AlertOrder => ({
    id: 'o1',
    orderNumber: 1,
    type: 'dine_in',
    status: 'open',
    tableId: 'tab',
    tableName: '4',
    closedAt: null,
    serverMembershipId: 'sam',
    online: false,
    lines: [],
    ...over,
  });
  const food = (l: KitchenLineRecord, name: string) => ({ ...l, name, quantity: 1 });

  it('lists ready food and open questions, oldest bill first', () => {
    const bills = kitchenAlertsOf([
      order({ id: 'late', lines: [food(line('x', { readyAt: at(9) }), 'Soup')] }),
      order({
        lines: [
          food(line('b', { readyAt: at(5) }), 'Fries'),
          food(line('a', { readyAt: at(2) }), 'Burger'),
          food(line('c', { readyAt: at(2), servedAt: at(3), servedByName: 'S' }), 'Served'),
          food(asked('d'), 'Fish'),
          food(line('e'), 'Still cooking'),
        ],
      }),
      order({ id: 'none', lines: [food(line('y'), 'Tea')] }),
      order({ id: 'gone', status: 'void', lines: [food(line('z', { readyAt: at(1) }), 'Pie')] }),
    ]);
    expect(bills.map((b) => b.orderId)).toEqual(['o1', 'late']);
    expect(bills[0]!.ready.map((r) => r.name)).toEqual(['Burger', 'Fries']);
    expect(bills[0]!.asks.map((a) => a.name)).toEqual(['Fish']);
  });

  it('leaves out a paid bill, but for what became ready after it was paid', () => {
    const paid = order({
      status: 'paid',
      closedAt: at(5),
      lines: [
        food(line('a', { readyAt: at(4) }), 'Eaten'),
        food(line('b', { readyAt: at(6) }), 'Dessert'),
      ],
    });
    expect(kitchenAlertsOf([paid])[0]!.ready.map((r) => r.name)).toEqual(['Dessert']);
  });

  it('counts each station’s tickets of today, and names older ones apart', () => {
    const t = (over: Partial<CountedTicket>): CountedTicket => ({
      stationId: 'grill',
      status: 'new',
      sentAt: at(20),
      doneAt: null,
      order: { status: 'open', tradingDay: 'today' },
      lines: [line('a')],
      ...over,
    });
    const ready = [line('a', { readyAt: at(21) })];
    const numbers = stationNumbers(
      [{ id: 'grill' }, { id: 'bar' }],
      [
        t({}),
        t({ sentAt: at(5) }),
        t({ lines: [line('a', { preparingAt: at(21) }), line('b')] }),
        t({ status: 'done', doneAt: at(21), lines: ready }),
        // Served, paid, or of yesterday: not waiting.
        t({
          status: 'done',
          doneAt: at(21),
          lines: [line('a', { readyAt: at(21), servedAt: at(22), servedByName: 'S' })],
        }),
        t({
          status: 'done',
          doneAt: at(21),
          lines: ready,
          order: { status: 'paid', tradingDay: 'today' },
        }),
        t({
          status: 'done',
          doneAt: at(21),
          lines: ready,
          order: { status: 'open', tradingDay: 'old' },
        }),
        t({ order: { status: 'open', tradingDay: 'old' } }),
        // A station that was removed.
        t({ stationId: 'gone' }),
      ],
      'today',
      new Date(at(21)),
    );
    expect(numbers).toEqual([
      { stationId: 'grill', new: 2, preparing: 1, ready: 1, urgent: 1, older: 1 },
      { stationId: 'bar', new: 0, preparing: 0, ready: 0, urgent: 0, older: 0 },
      { stationId: null, new: 1, preparing: 0, ready: 0, urgent: 0, older: 0 },
    ]);
  });

  it('counts what an earlier day left on the screen: to make, and finished but never bumped', () => {
    const old = (over: Partial<CountedTicket>): CountedTicket => ({
      stationId: null,
      status: 'done',
      sentAt: at(5),
      doneAt: at(6),
      bumpedAt: null,
      order: { status: 'paid', tradingDay: 'old' },
      lines: [line('a', { readyAt: at(6) })],
      ...over,
    });
    const older = (...tickets: CountedTicket[]) =>
      stationNumbers([], tickets, 'today', new Date(at(21)))[0]!.older;
    expect(older(old({}), old({ status: 'new', doneAt: null, lines: [line('a')] }))).toBe(2);
    // Bumped, served, or its bill cancelled: off the screen.
    expect(
      older(
        old({ bumpedAt: at(7) }),
        old({ lines: [line('a', { readyAt: at(6), servedAt: at(7), servedByName: 'S' })] }),
        old({ order: { status: 'void', tradingDay: 'old' } }),
      ),
    ).toBe(0);
  });
});
