import type { LineComp } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkCloseFree, checkUncomp, compsOf, planComp } from './comps';
import { PosError } from './errors';
import { buildOrder, type LineRecord, type OrderRecord } from './orders';
import { planRefund } from './payments';

const RATE = 88_750;
const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const header: OrderRecord = {
  id: uuid(100),
  locationId: uuid(1),
  orderNumber: 1,
  tradingDay: '2026-12-19',
  type: 'takeaway',
  status: 'open',
  tableId: null,
  covers: 1,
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
const given: Omit<LineComp, 'quantity'> = {
  reason: 'Long wait',
  at: '2026-12-19T12:30:00.000Z',
  byName: 'Marco Rossi',
  approvedByName: 'Ana Costa',
};
const bill = (lines: LineRecord[], status: OrderRecord['status'] = 'open') =>
  buildOrder({ order: { ...header, status }, lines, payments: [], tableName: null });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PosError) return e.code;
    throw e;
  }
  return 'ok';
};
/** The lines after giving `wanted` free. */
const comp = (lines: LineRecord[], wanted?: { lineId: string; quantity: number }[]) => {
  const plan = planComp({ lines: bill(lines).lines, hasPayments: false }, wanted, given);
  const comps = new Map(plan.lines.map((l) => [l.lineId, l.comps]));
  return lines.map((l) => ({ ...l, comps: comps.get(l.id) ?? l.comps }));
};

describe('complimentary', () => {
  it('charges neither price nor tax for what is free, and keeps the line', () => {
    const o = bill(comp([line(1, 1_200, 2), line(2, 500)], [{ lineId: uuid(201), quantity: 1 }]));
    expect(o.lines[0]).toMatchObject({ quantity: 2, netMinor: 1_200, taxMinor: 106 });
    expect(o).toMatchObject({ subtotalMinor: 1_700, taxMinor: 106 + 44 });
    expect(compsOf(o.lines)).toMatchObject([{ name: 'Item 1', quantity: 1, amountMinor: 1_200 }]);
  });

  it('the whole bill comes to nothing and can close; a bill with something to pay cannot', () => {
    const lines = comp([line(1, 1_200, 2), line(2, 500), line(3, 900, 1, 'void')]);
    const o = bill(lines);
    expect(o).toMatchObject({ totalMinor: 0, taxMinor: 0, balanceMinor: 0 });
    expect(code(() => checkCloseFree(o))).toBe('ok');
    expect(code(() => checkCloseFree(bill([line(1, 1_200)])))).toBe('NOT_PAID');
    expect(code(() => checkCloseFree(bill([])))).toBe('EMPTY_BILL');
    expect(code(() => comp(lines))).toBe('NOTHING_TO_COMP');
  });

  it('refuses new and void items, more than is charged for, and a paid-on bill as a whole', () => {
    const one = (l: LineRecord, quantity = 1) =>
      code(() => comp([l], [{ lineId: l.id, quantity }]));
    expect(one(line(1, 100, 1, 'pending'))).toBe('LINE_PENDING');
    expect(one(line(1, 100, 1, 'void'))).toBe('LINE_VOID');
    expect(one(line(1, 100, 2), 3)).toBe('ALREADY_COMPED');
    expect(code(() => comp([line(1, 100, 1, 'pending')]))).toBe('UNSENT_ITEMS');
    expect(
      code(() =>
        planComp({ lines: bill([line(1, 100)]).lines, hasPayments: true }, undefined, given),
      ),
    ).toBe('HAS_PAYMENTS');
    expect(code(() => checkUncomp(bill([line(1, 100)]).lines[0]!))).toBe('NOT_COMPED');
  });

  it('a refund never gives back what was free', () => {
    const lines = comp(
      [line(1, 1_200, 2), line(2, 500)],
      [
        { lineId: uuid(201), quantity: 1 },
        { lineId: uuid(202), quantity: 1 },
      ],
    );
    const open = bill(lines);
    const o = buildOrder({
      order: { ...header, status: 'paid' },
      lines,
      payments: [
        {
          id: uuid(300),
          kind: 'payment',
          method: 'card',
          amountMinor: open.totalMinor,
          tipMinor: 0,
          tenderedMinor: null,
          changeMinor: 0,
          reference: null,
          label: null,
          takenByName: 'Marco Rossi',
          reason: null,
          approvedByName: null,
          createdAt: '2026-12-19T13:00:00.000Z',
        },
      ],
      tableName: null,
    });
    const plan = planRefund(o, {});
    expect(plan.parts).toMatchObject([{ line: { id: uuid(201) }, quantity: 1, netMinor: 1_200 }]);
    expect(plan.full).toBe(true);
    expect(plan.amountMinor).toBe(o.totalMinor);
  });

  it('a bill with part of it free costs the same as one without those items (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            price: fc.integer({ min: 0, max: 50_000 }),
            quantity: fc.integer({ min: 1, max: 9 }),
            free: fc.integer({ min: 0, max: 9 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (items) => {
          const lines = items.map((i, n) => line(n, i.price, i.quantity));
          const wanted = items.flatMap((i, n) => {
            const quantity = Math.min(i.free, i.quantity);
            return quantity ? [{ lineId: uuid(200 + n), quantity }] : [];
          });
          const some = bill(wanted.length ? comp(lines, wanted) : lines);
          const less = bill(
            items.flatMap((i, n) =>
              i.quantity > i.free ? [line(n, i.price, i.quantity - i.free)] : [],
            ),
          );
          expect(some.totalMinor).toBe(less.totalMinor);
          expect(some.taxMinor).toBe(less.taxMinor);
        },
      ),
    );
  });
});
