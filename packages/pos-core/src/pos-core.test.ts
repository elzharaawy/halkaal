import { type Payment, type PosMenu } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countOutcome, drawerTotals } from './drawer';
import { PosError } from './errors';
import { findMenuItem, priceLine } from './lines';
import { buildOrder, type LineRecord, type OrderRecord } from './orders';
import { checkPayment, planRefund } from './payments';

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const RATE = 88_750; // 8.875%

const menu: PosMenu = {
  locationId: uuid(1),
  businessId: uuid(2),
  currency: 'USD',
  courseNames: ['Starters', 'Mains', 'Desserts'],
  taxCategories: [{ id: uuid(3), name: 'Sales tax', ratePpm: RATE }],
  stations: [],
  categories: [
    {
      id: uuid(4),
      name: 'Mains',
      items: [
        {
          id: uuid(10),
          name: 'Burger',
          description: null,
          priceMinor: 1200,
          taxCategoryId: uuid(3),
          stationId: null,
          modifierGroups: [
            {
              id: uuid(20),
              name: 'Cook',
              minSelect: 1,
              maxSelect: 1,
              options: [
                { id: uuid(21), name: 'Medium', priceDeltaMinor: 0 },
                { id: uuid(22), name: 'Well done', priceDeltaMinor: 0 },
              ],
            },
            {
              id: uuid(30),
              name: 'Extras',
              minSelect: 0,
              maxSelect: 2,
              options: [
                { id: uuid(31), name: 'Bacon', priceDeltaMinor: 250 },
                { id: uuid(32), name: 'No bun', priceDeltaMinor: -1500 },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PosError) return `${e.statusCode} ${e.code}`;
    throw e;
  }
  return 'ok';
};

const header: OrderRecord = {
  id: uuid(100),
  locationId: uuid(1),
  orderNumber: 1,
  tradingDay: '2026-12-19',
  type: 'dine_in',
  status: 'open',
  tableId: null,
  covers: 2,
  note: null,
  version: 1,
  currency: 'USD',
  openedAt: '2026-12-19T12:00:00.000Z',
  openedByName: 'Marco Rossi',
  closedAt: null,
};
const line = (n: number, unitPriceMinor: number, quantity = 1, status = 'sent'): LineRecord => ({
  id: uuid(200 + n),
  menuItemId: uuid(10),
  name: `Item ${n}`,
  quantity,
  unitPriceMinor,
  taxRatePpm: RATE,
  seat: null,
  course: 1,
  note: null,
  modifiers: [],
  status: status as LineRecord['status'],
  stationId: null,
  ticketId: null,
  sentAt: null,
  voidReason: null,
  voidedByName: null,
  voidApprovedByName: null,
});
const payment = (amountMinor: number, extra: Partial<Payment> = {}): Payment => ({
  id: uuid(300 + amountMinor),
  kind: 'payment',
  method: 'card',
  amountMinor,
  tipMinor: 0,
  tenderedMinor: null,
  changeMinor: 0,
  reference: null,
  label: null,
  takenByName: 'Marco Rossi',
  reason: null,
  approvedByName: null,
  createdAt: '2026-12-19T13:00:00.000Z',
  ...extra,
});

describe('priceLine()', () => {
  const burger = findMenuItem(menu, uuid(10));

  it('prices from the menu with modifier snapshots', () => {
    expect(priceLine(burger, [uuid(21), uuid(31), uuid(31)])).toEqual({
      unitPriceMinor: 1450,
      modifiers: [
        { optionId: uuid(21), groupName: 'Cook', name: 'Medium', priceDeltaMinor: 0 },
        { optionId: uuid(31), groupName: 'Extras', name: 'Bacon', priceDeltaMinor: 250 },
      ],
    });
  });

  it('enforces min/max, foreign options and non-negative prices', () => {
    expect(code(() => priceLine(burger, []))).toBe('400 MODIFIER_RULE');
    expect(code(() => priceLine(burger, [uuid(21), uuid(22)]))).toBe('400 MODIFIER_RULE');
    expect(code(() => priceLine(burger, [uuid(21), uuid(99)]))).toBe('400 MODIFIER_RULE');
    expect(code(() => priceLine(burger, [uuid(21), uuid(32)]))).toBe('400 MODIFIER_RULE');
    expect(code(() => findMenuItem(menu, uuid(11)))).toBe('400 ITEM_UNAVAILABLE');
  });
});

describe('buildOrder()', () => {
  it('totals the lines that are not void and what is left to pay', () => {
    const order = buildOrder({
      order: header,
      lines: [line(1, 1200, 2), line(2, 500), line(3, 900, 1, 'void'), line(4, 300, 1, 'pending')],
      payments: [payment(1000, { tipMinor: 200 })],
      refundedQuantity: new Map([[uuid(201), 1]]),
    });
    expect(order.subtotalMinor).toBe(2400 + 500 + 300);
    expect(order.taxMinor).toBe(
      order.lines.filter((l) => l.status !== 'void').reduce((s, l) => s + l.taxMinor, 0),
    );
    expect(order.totalMinor).toBe(order.subtotalMinor + order.taxMinor);
    expect(order).toMatchObject({ pendingCount: 1, paidMinor: 1000, tipsMinor: 200 });
    expect(order.balanceMinor).toBe(order.totalMinor - 1000);
    expect(order.lines[0]?.refundedQuantity).toBe(1);
  });
});

describe('checkPayment()', () => {
  const sent = buildOrder({ order: header, lines: [line(1, 1000)], payments: [] });

  it('gives change and closes the bill when paid in full', () => {
    const total = sent.totalMinor;
    expect(
      checkPayment(sent, {
        method: 'cash',
        amountMinor: total,
        tipMinor: 100,
        tenderedMinor: 2000,
      }),
    ).toEqual({ changeMinor: 2000 - total - 100, closesOrder: true });
    expect(checkPayment(sent, { method: 'card', amountMinor: 500, tipMinor: 0 })).toEqual({
      changeMinor: 0,
      closesOrder: false,
    });
  });

  it('refuses unsent items, overpaying, short cash and a part already paid', () => {
    const pending = buildOrder({
      order: header,
      lines: [line(1, 1000, 1, 'pending')],
      payments: [],
    });
    expect(code(() => checkPayment(pending, { method: 'card', amountMinor: 1, tipMinor: 0 }))).toBe(
      '409 UNSENT_ITEMS',
    );
    expect(
      code(() =>
        checkPayment(sent, { method: 'card', amountMinor: sent.totalMinor + 1, tipMinor: 0 }),
      ),
    ).toBe('409 MORE_THAN_DUE');
    expect(
      code(() =>
        checkPayment(sent, { method: 'cash', amountMinor: 500, tipMinor: 100, tenderedMinor: 599 }),
      ),
    ).toBe('400 NOT_ENOUGH_CASH');
    const half = buildOrder({
      order: header,
      lines: [line(1, 1000)],
      payments: [payment(500, { label: 'Seat 1' })],
    });
    expect(
      code(() =>
        checkPayment(half, { method: 'card', amountMinor: 1, tipMinor: 0, label: 'Seat 1' }),
      ),
    ).toBe('409 PART_PAID');
    const paid = buildOrder({
      order: header,
      lines: [line(1, 1000)],
      payments: [payment(sent.totalMinor)],
    });
    expect(code(() => checkPayment(paid, { method: 'card', amountMinor: 1, tipMinor: 0 }))).toBe(
      '409 NOTHING_TO_PAY',
    );
  });
});

describe('planRefund()', () => {
  const paidOrder = (lines: LineRecord[], tipMinor = 0) => {
    const open = buildOrder({ order: header, lines, payments: [] });
    return buildOrder({
      order: { ...header, status: 'paid' },
      lines,
      payments: [payment(open.totalMinor, { tipMinor })],
    });
  };

  it('refunds everything left, tips only on a full refund', () => {
    const order = paidOrder([line(1, 1200, 2), line(2, 500)], 300);
    const all = planRefund(order, { includeTips: true });
    expect(all).toMatchObject({
      amountMinor: order.totalMinor,
      tipMinor: 300,
      full: true,
      label: 'Full refund',
    });
    expect(
      code(() =>
        planRefund(order, { lines: [{ lineId: uuid(202), quantity: 1 }], includeTips: true }),
      ),
    ).toBe('400 TIPS_FULL_REFUND_ONLY');
  });

  it('refuses unpaid bills, unknown lines, duplicates and too many', () => {
    const order = paidOrder([line(1, 1200, 2)]);
    expect(code(() => planRefund({ ...order, status: 'open' }, {}))).toBe('409 NOT_PAID');
    expect(code(() => planRefund(order, { lines: [{ lineId: uuid(999), quantity: 1 }] }))).toBe(
      '400 UNKNOWN_LINE',
    );
    expect(
      code(() =>
        planRefund(order, {
          lines: [
            { lineId: uuid(201), quantity: 1 },
            { lineId: uuid(201), quantity: 1 },
          ],
        }),
      ),
    ).toBe('400 DUPLICATE_LINE');
    expect(code(() => planRefund(order, { lines: [{ lineId: uuid(201), quantity: 3 }] }))).toBe(
      '409 ALREADY_REFUNDED',
    );
  });

  it('refunds one unit at a time and gives back exactly what was paid (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 99_999 }),
        fc.integer({ min: 1, max: 12 }),
        (price, qty) => {
          const lines = [line(1, price, qty)];
          const order = paidOrder(lines);
          let refunded = 0;
          const prior = new Map<string, { netMinor: number; taxMinor: number }>();
          for (let i = 0; i < qty; i++) {
            const current = buildOrder({
              order: { ...header, status: 'paid' },
              lines,
              payments: order.payments,
              refundedQuantity: new Map([[uuid(201), i]]),
            });
            const plan = planRefund(
              current,
              { lines: [{ lineId: uuid(201), quantity: 1 }] },
              prior,
            );
            const p = plan.parts[0]!;
            const before = prior.get(uuid(201)) ?? { netMinor: 0, taxMinor: 0 };
            prior.set(uuid(201), {
              netMinor: before.netMinor + p.netMinor,
              taxMinor: before.taxMinor + p.taxMinor,
            });
            expect(p.taxMinor).toBeGreaterThanOrEqual(0);
            refunded += plan.amountMinor;
          }
          expect(refunded).toBe(order.totalMinor);
        },
      ),
    );
  });
});

describe('drawer', () => {
  it('works out expected cash and the count outcome', () => {
    const totals = drawerTotals(
      15_000,
      [
        { kind: 'payment', amountMinor: 3000, tipMinor: 300 },
        { kind: 'refund', amountMinor: 500, tipMinor: 0 },
      ],
      [
        { kind: 'in', amountMinor: 2000 },
        { kind: 'out', amountMinor: 890 },
      ],
    );
    expect(totals).toEqual({
      cashSalesMinor: 3000,
      cashTipsMinor: 300,
      cashRefundsMinor: 500,
      paidInMinor: 2000,
      paidOutMinor: 890,
      expectedMinor: 15_000 + 3000 + 300 - 500 + 2000 - 890,
    });
    expect(countOutcome(10_000, { '100': 90 })).toEqual({
      countedMinor: 9000,
      expectedMinor: 10_000,
      differenceMinor: -1000,
      needsApproval: true,
    });
    expect(countOutcome(10_000, { '1': 10_500 }).needsApproval).toBe(false);
  });
});
