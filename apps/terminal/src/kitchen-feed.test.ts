import { newId, type KitchenAlertBill, type KitchenAlerts, type Order } from '@tably/domain';
import { describe, expect, it } from 'vitest';
import { printsText } from './failed-prints';
import {
  alertsFor,
  approvalText,
  floorMarks,
  itemsText,
  soundsOf,
  stillCalling,
  waitedText,
  waitOf,
  withKitchen,
} from './kitchen-feed';

const NOW = Date.parse('2026-12-31T18:30:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const me = newId();
const other = newId();

const food = (name: string, minutes: number, quantity = 1) => ({
  lineId: newId(),
  name,
  quantity,
  readyAt: ago(minutes),
});
const question = (name: string, minutes: number) => ({
  lineId: newId(),
  name,
  quantity: 1,
  ask: {
    id: newId(),
    reason: 'Sold out',
    at: ago(minutes),
    byName: 'Grill screen',
    status: 'open' as const,
    answeredAt: null,
    answeredByName: null,
  },
});
let n = 0;
const bill = (over: Partial<KitchenAlertBill> = {}): KitchenAlertBill => ({
  orderId: newId(),
  orderNumber: ++n,
  status: 'open',
  tableId: newId(),
  tableName: '7',
  online: false,
  serverMembershipId: me,
  ready: [],
  asks: [],
  ...over,
});
/** Signed in 20 minutes ago. */
const answer = (bills: KitchenAlertBill[]): KitchenAlerts => ({
  now: new Date(NOW).toISOString(),
  signedInAt: ago(20),
  bills,
  failedPrints: null,
});
const places = (bills: KitchenAlertBill[], who = me) =>
  alertsFor(answer(bills), who, NOW).map((a) => a.place);

describe('whose alert it is', () => {
  it('is the waiter’s of the table; an order without a table is everybody’s', () => {
    const soup = [food('Soup', 1)];
    const bills = [
      bill({ ready: soup }),
      bill({ ready: soup, tableName: '9', serverMembershipId: other }),
      bill({ ready: soup, tableId: null, tableName: null, orderNumber: 14 }),
      bill({ ready: soup, tableId: null, tableName: null, orderNumber: 15, online: true }),
    ];
    expect(places(bills)).toEqual(['Table 7', 'Takeaway #14', 'Online order #15']);
    expect(places(bills, other)).toEqual(['Table 9', 'Takeaway #14', 'Online order #15']);
  });

  it('leaves out food that was ready before the sign-in, but not a question that waits for an answer', () => {
    const before = bill({ ready: [food('Soup', 21)] });
    const both = bill({
      ready: [food('Soup', 21), food('Pie', 3)],
      asks: [question('Burger', 25)],
    });
    const [only, ...rest] = alertsFor(answer([before, both]), me, NOW);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      orderId: both.orderId,
      ready: [{ name: 'Pie' }],
      asks: [{ name: 'Burger' }],
    });
    // The floor marks both, for everybody.
    const marks = floorMarks(answer([before, both]), NOW);
    expect(marks.get(before.orderId)).toEqual({ ready: 1, asks: 0, wait: 'late' });
    expect(marks.get(both.orderId)).toEqual({ ready: 2, asks: 1, wait: 'late' });
  });
});

describe('how long it waits', () => {
  it('turns amber after 5 minutes and red after 10', () => {
    expect([0, 4.9, 5, 9.9, 10, 60].map((m) => waitOf(ago(m), NOW))).toEqual([
      'fresh',
      'fresh',
      'warn',
      'warn',
      'late',
      'late',
    ]);
    expect(waitedText(ago(4.9), NOW)).toBe('4 min');
    expect(waitedText(ago(5), NOW)).toBe('5 min');
  });

  it('gives a bill the colour of what waited longest', () => {
    const b = bill({ ready: [food('Pie', 6), food('Soup', 1)] });
    expect(alertsFor(answer([b]), me, NOW)[0]).toMatchObject({ wait: 'warn' });
  });
});

describe('the chime', () => {
  it('sounds once for each item, also when it is cut or moved to another table', () => {
    const soup = food('Soup', 1, 2);
    const heard = new Set(soundsOf(alertsFor(answer([bill({ ready: [soup] })]), me, NOW)));
    const fresh = (bills: KitchenAlertBill[]) =>
      soundsOf(alertsFor(answer(bills), me, NOW)).filter((s) => !heard.has(s));
    expect(fresh([bill({ ready: [soup] })])).toEqual([]);
    // One of the two went to table 3 as a line of its own.
    expect(
      fresh([
        bill({ ready: [{ ...soup, quantity: 1 }] }),
        bill({ tableName: '3', ready: [{ ...soup, lineId: newId(), quantity: 1 }] }),
      ]),
    ).toEqual([]);
    // Recalled by the kitchen and ready again; something new; a question.
    expect(fresh([bill({ ready: [{ ...soup, readyAt: ago(0) }] })])).toHaveLength(1);
    expect(
      fresh([bill({ ready: [soup, food('Pie', 0)], asks: [question('Burger', 0)] })]),
    ).toHaveLength(2);
  });

  it('sounds again only for red food that nobody silenced', () => {
    const at = (minutes: number) =>
      alertsFor(answer([bill({ ready: [food('Soup', minutes)] })]), me, NOW);
    expect(stillCalling(at(9), new Set())).toBe(false);
    const late = at(12);
    expect(stillCalling(late, new Set())).toBe(true);
    expect(stillCalling(late, new Set([late[0]!.ready[0]!.key]))).toBe(false);
    // Silenced for one item, not for the next.
    const two = alertsFor(answer([bill({ ready: [food('Soup', 12), food('Pie', 11)] })]), me, NOW);
    expect(stillCalling(two, new Set([two[0]!.ready[0]!.key]))).toBe(true);
  });
});

describe('the order on the screen', () => {
  it('takes how far the kitchen is, never the version or anything else of the bill', () => {
    const line = { id: newId(), status: 'sent', quantity: 1, kitchen: null };
    const mine = { id: newId(), version: 3, covers: 2, lines: [line] } as unknown as Order;
    const kitchen = {
      preparingAt: ago(3),
      readyAt: null,
      servedAt: null,
      servedByName: null,
      ask: null,
    };
    const now = {
      ...mine,
      version: 5,
      covers: 4,
      lines: [
        { ...line, quantity: 2, kitchen },
        { ...line, id: newId() },
      ],
    } as unknown as Order;
    expect(withKitchen(mine, now)).toEqual({ ...mine, lines: [{ ...line, kitchen }] });
    // Another bill: the answer came too late.
    expect(withKitchen(mine, { ...now, id: newId() })).toBe(mine);
  });
});

it('says what it is about', () => {
  expect(itemsText([food('Margherita', 1, 2), food('Burger', 1)])).toBe('2× Margherita, 1× Burger');
  expect(approvalText({ approvedByName: 'Ana Costa' })).toBe(' · approved by Ana Costa');
  expect(approvalText({ askedByName: 'Grill screen', approvedByName: null })).toBe(
    ' · asked by the kitchen (Grill screen)',
  );
  expect(approvalText({ approvedByName: null })).toBe('');
  expect([0, 1, 3].map(printsText)).toEqual([
    'That was printed on another till already',
    'Printing it again',
    'Printing 3 prints again',
  ]);
});
