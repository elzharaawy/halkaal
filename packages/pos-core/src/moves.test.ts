import { chargedQuantity, compedQuantity, type GivenDiscount, type LineComp } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkRemoveDiscount, discountRows, planDiscount } from './discounts';
import { PosError } from './errors';
import {
  checkJoinable,
  checkTakesItems,
  checkWaiter,
  planJoin,
  planMoveItems,
  UNLOCK_MINUTES,
  type MovingBill,
} from './moves';
import { buildOrder, type LineRecord, type OrderRecord } from './orders';
import { receiptOf } from './payments';
import { checkChange } from './rules';

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
let next = 5000;
const newId = () => uuid(next++);
const header: OrderRecord = {
  id: uuid(100),
  locationId: uuid(1),
  orderNumber: 1,
  tradingDay: '2026-12-30',
  type: 'dine_in',
  status: 'open',
  tableId: null,
  covers: 1,
  note: null,
  version: 1,
  currency: 'USD',
  openedAt: '2026-12-30T12:00:00.000Z',
  openedByName: 'Marco Rossi',
  closedAt: null,
};
const line = (
  n: number,
  unitPriceMinor: number,
  quantity = 1,
  extra: Partial<LineRecord> = {},
): LineRecord => ({
  id: uuid(200 + n),
  menuItemId: uuid(10),
  name: `Item ${n}`,
  quantity,
  unitPriceMinor,
  taxRatePpm: 88_750,
  seat: null,
  course: 1,
  note: null,
  modifiers: [],
  status: 'sent',
  stationId: null,
  ticketId: null,
  sentAt: null,
  voidReason: null,
  voidedByName: null,
  voidApprovedByName: null,
  ...extra,
});
const off = (
  n: number,
  kind: GivenDiscount['kind'],
  value: number,
  extra: Partial<GivenDiscount> = {},
): GivenDiscount => ({
  id: uuid(900 + n),
  discountId: uuid(50),
  name: `Discount ${n}`,
  kind,
  value,
  includesAlcohol: true,
  reason: null,
  at: '2026-12-30T12:30:00.000Z',
  byName: 'Marco Rossi',
  approvedByName: null,
  limit: null,
  afterBill: false,
  ...extra,
});
const free = (quantity: number): LineComp => ({
  quantity,
  reason: 'Birthday',
  at: '2026-12-30T12:20:00.000Z',
  byName: 'Ana Costa',
  approvedByName: null,
});
const bill = (
  lines: LineRecord[],
  discount: GivenDiscount | null = null,
  extra: Partial<MovingBill<LineRecord>> = {},
): MovingBill<LineRecord> => ({
  lines,
  discount,
  covers: 2,
  note: null,
  customerId: null,
  ...extra,
});
const order = (b: Pick<MovingBill<LineRecord>, 'lines' | 'discount'>) =>
  buildOrder({ order: { ...header, discount: b.discount }, lines: b.lines, payments: [] });
/** What each discount comes to, by the gift it is. */
const given = (...orders: ReturnType<typeof order>[]) => {
  const sum: Record<string, number> = {};
  for (const r of orders.flatMap(discountRows))
    sum[r.given.id] = (sum[r.given.id] ?? 0) + r.amountMinor;
  return sum;
};
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PosError) return [e.statusCode, e.code];
    throw e;
  }
  return null;
};

// ─── any bill ───────────────────────────────────────────────────────────────

const LIMIT = { ppm: 200_000, maxMinor: 1_500 };
const anyDiscount = (n: number, most: number) =>
  fc
    .record({
      percent: fc.boolean(),
      ppm: fc.integer({ min: 1, max: 900_000 }),
      cents: fc.integer({ min: 1, max: most }),
      staff: fc.boolean(),
      includesAlcohol: fc.boolean(),
    })
    .map((d) =>
      off(n, d.percent ? 'percent' : 'amount', d.percent ? d.ppm : d.cents, {
        limit: d.staff ? LIMIT : null,
        includesAlcohol: d.includesAlcohol,
      }),
    );
const anyLine = (n: number) =>
  fc
    .record({
      price: fc.integer({ min: 100, max: 5_000 }),
      quantity: fc.integer({ min: 1, max: 6 }),
      gone: fc.integer({ min: 0, max: 9 }),
      freeOf: fc.integer({ min: 0, max: 6 }),
      rate: fc.constantFrom(0, 40_000, 88_750),
      alcohol: fc.boolean(),
      discount: fc.option(anyDiscount(n, 90), { nil: null }),
    })
    .map((l) =>
      line(n, l.price, l.quantity, {
        taxRatePpm: l.rate,
        alcohol: l.alcohol,
        discount: l.discount,
        status: l.gone === 0 ? 'void' : l.gone < 3 ? 'pending' : 'sent',
        comps: l.freeOf > 0 && l.freeOf <= l.quantity ? [free(l.freeOf)] : [],
      }),
    );
const anyBill = (from: number) =>
  fc
    .integer({ min: 1, max: 5 })
    .chain((count) =>
      fc.record({
        lines: fc.tuple(...Array.from({ length: count }, (_, i) => anyLine(from + i))),
        discount: fc.option(anyDiscount(from + 9, 90), { nil: null }),
      }),
    )
    .map((b) => bill(b.lines as LineRecord[], b.discount));

// ─── join ───────────────────────────────────────────────────────────────────

describe('joining two bills', () => {
  it('comes to the two bills added up: items, every discount, tax and total', () => {
    fc.assert(
      fc.property(anyBill(0), anyBill(20), (from, into) => {
        const [a, b] = [order(from), order(into)];
        const plan = planJoin(from, into);
        const all = order({ lines: [...into.lines, ...plan.lines], discount: into.discount });
        expect(plan.lines.map((l) => l.id)).toEqual(from.lines.map((l) => l.id));
        expect({
          net: all.subtotalMinor,
          off: all.discountMinor,
          tax: all.taxMinor,
          total: all.totalMinor,
        }).toEqual({
          net: a.subtotalMinor + b.subtotalMinor,
          off: a.discountMinor! + b.discountMinor!,
          tax: a.taxMinor + b.taxMinor,
          total: a.totalMinor + b.totalMinor,
        });
        expect(given(all)).toEqual(given(a, b));
        // Line by line, on both sides.
        for (const l of [...a.lines, ...b.lines])
          expect(all.lines.find((x) => x.id === l.id)).toMatchObject({
            netMinor: l.netMinor,
            taxMinor: l.taxMinor,
            discountMinor: l.discountMinor,
          });
      }),
      { numRuns: 400 },
    );
  });

  it('can be done again and again, through a third bill', () => {
    fc.assert(
      fc.property(anyBill(0), anyBill(20), anyBill(40), (a, b, c) => {
        const whole = [a, b, c].map(order);
        const ab = { ...b, lines: [...b.lines, ...planJoin(a, b).lines] };
        const abc = order({ ...c, lines: [...c.lines, ...planJoin(ab, c).lines] });
        expect(abc.totalMinor).toBe(whole.reduce((n, o) => n + o.totalMinor, 0));
        expect(given(abc)).toEqual(given(...whole));
      }),
    );
  });

  it('keeps the discount of the bill that stays for what is ordered later, and gives none to what arrived', () => {
    const from = bill([line(1, 1000)]);
    const into = bill([line(2, 2000)], off(1, 'percent', 100_000));
    const lines = [...into.lines, ...planJoin(from, into).lines, line(3, 500)];
    const o = order({ ...into, lines });
    expect(o.lines.map((l) => l.discountMinor)).toEqual([200, 0, 50]);
  });

  it('adds up guests, keeps both notes and the customer there is, and moves seats up', () => {
    const from = bill(
      [line(1, 100, 1, { seat: 1 }), line(2, 100, 1, { seat: 19 }), line(3, 100)],
      null,
      {
        covers: 60,
        note: 'Nut allergy',
        customerId: uuid(7),
      },
    );
    const into = bill([line(4, 100, 1, { seat: 3 })], null, { covers: 2, note: 'Birthday' });
    const plan = planJoin(from, into);
    expect(plan.lines.map((l) => l.seat)).toEqual([4, null, null]);
    expect(plan).toMatchObject({ covers: 62, note: 'Birthday · Nut allergy', customerId: uuid(7) });
    expect(planJoin({ ...from, covers: 99 }, into).covers).toBe(100);
    expect(planJoin(from, { ...into, customerId: uuid(8), note: null })).toMatchObject({
      customerId: uuid(8),
      note: 'Nut allergy',
    });
  });

  it('is refused with a payment, a split, an online order, a closed bill or the same bill', () => {
    const open = { id: 'a', status: 'open', orderNumber: 7, hasPayments: false, online: false };
    const other = { ...open, id: 'b', orderNumber: 8 };
    expect(code(() => checkJoinable(open, other))).toBeNull();
    expect(code(() => checkJoinable(open, open))).toEqual([400, 'SAME_BILL']);
    for (const [change, says] of [
      [{ hasPayments: true }, 'HAS_PAYMENTS'],
      [{ splitAt: '2026-12-30T12:00:00.000Z' }, 'BILL_IS_SPLIT'],
      [{ online: true }, 'ONLINE_ORDER'],
      [{ status: 'paid' }, 'ORDER_CLOSED'],
    ] as const) {
      expect(code(() => checkJoinable({ ...open, ...change }, other))).toEqual([409, says]);
      expect(code(() => checkJoinable(open, { ...other, ...change }))).toEqual([409, says]);
    }
    // The message says which bill it is about.
    expect(() => checkJoinable(open, { ...other, hasPayments: true })).toThrow(/#8/);
  });

  it('a change to a bill that was joined names the bill it went to', () => {
    const joined = {
      status: 'void',
      version: 3,
      mergedInto: { orderId: uuid(3), orderNumber: 14 },
    };
    expect(code(() => checkChange(joined))).toEqual([409, 'ORDER_CLOSED']);
    expect(() => checkChange(joined)).toThrow(/#14/);
  });
});

// ─── move items ─────────────────────────────────────────────────────────────

describe('moving items', () => {
  const pick = (b: MovingBill<LineRecord>, want: number[]) =>
    b.lines.flatMap((l, i) => {
      const quantity = Math.min(want[i] ?? 0, l.quantity);
      return l.status === 'void' || quantity === 0 ? [] : [{ lineId: l.id, quantity }];
    });
  const live = (lines: readonly LineRecord[]) => lines.filter((l) => l.status !== 'void');

  it('loses, doubles and reprices nothing: both bills together come to what the one did', () => {
    fc.assert(
      fc.property(
        anyBill(0),
        anyBill(20),
        fc.array(fc.integer({ min: 0, max: 6 }), { minLength: 5, maxLength: 5 }),
        (from, into, want) => {
          const items = pick(from, want);
          const everything = live(from.lines).reduce((n, l) => n + l.quantity, 0);
          fc.pre(items.length > 0 && items.reduce((n, i) => n + i.quantity, 0) < everything);
          const [a, b] = [order(from), order(into)];
          const plan = planMoveItems(from, items, { newId, onto: into });
          const left = order({ lines: plan.stay, discount: plan.discount });
          const there = order({ lines: [...into.lines, ...plan.goes], discount: into.discount });

          expect(left.subtotalMinor + there.subtotalMinor).toBe(a.subtotalMinor + b.subtotalMinor);
          expect(left.discountMinor! + there.discountMinor!).toBe(
            a.discountMinor! + b.discountMinor!,
          );
          expect(given(left, there)).toEqual(given(a, b));
          // Tax is worked out per line: a line cut in two may round by a cent, one that goes whole may not.
          const tax = left.taxMinor + there.taxMinor - a.taxMinor - b.taxMinor;
          expect(Math.abs(tax)).toBeLessThanOrEqual(plan.cut.length);

          for (const l of from.lines) {
            const mine = [...plan.stay, ...plan.goes].filter(
              (x) => x.id === l.id || plan.cut.some((c) => c.from === l.id && c.to === x.id),
            );
            expect(mine.reduce((n, x) => n + x.quantity, 0)).toBe(l.quantity);
            expect(mine.reduce((n, x) => n + compedQuantity(x), 0)).toBe(compedQuantity(l));
            for (const x of mine) {
              expect(x).toMatchObject({ name: l.name, unitPriceMinor: l.unitPriceMinor });
              expect(x.status).toBe(l.status);
              expect(chargedQuantity(x)).toBeGreaterThanOrEqual(0);
            }
          }
          for (const i of items) {
            const gone = plan.goes.find(
              (x) =>
                x.id === i.lineId || plan.cut.some((c) => c.from === i.lineId && c.to === x.id),
            );
            expect(gone?.quantity).toBe(i.quantity);
          }
          const ids = [...plan.stay, ...plan.goes].map((l) => l.id);
          expect(new Set(ids).size).toBe(ids.length);
        },
      ),
      { numRuns: 600 },
    );
  });

  it('a $ amount off the bill is shared out once: what is ordered later gets none of it', () => {
    const from = bill([line(1, 1000), line(2, 3000)], off(1, 'amount', 400));
    const plan = planMoveItems(from, [{ lineId: line(1, 1).id, quantity: 1 }], { newId });
    expect(plan.discount).toBeNull();
    const left = order({ lines: [...plan.stay, line(3, 9000)], discount: plan.discount });
    expect(left.lines.map((l) => l.discountMinor)).toEqual([300, 0]);
    expect(order({ lines: plan.goes, discount: null }).discountMinor).toBe(100);
  });

  it('a % stays for what is ordered later, and staff never get past their limit by moving items', () => {
    const limit = { ppm: 100_000, maxMinor: 500 };
    const from = bill([line(1, 3000), line(2, 1000)], off(1, 'percent', 100_000, { limit }));
    expect(order(from).discountMinor).toBe(400);
    const plan = planMoveItems(from, [{ lineId: line(1, 1).id, quantity: 1 }], { newId });
    const left = order({ lines: [...plan.stay, line(3, 9000)], discount: plan.discount });
    // $4.00 of the $5.00 is given; $1.00 is left for the $90.00 that came later.
    expect(left.lines.map((l) => l.discountMinor)).toEqual([100, 100]);
  });

  it('what is paid for goes before what was given free, and seats stay behind', () => {
    const from = bill([line(1, 1000, 3, { comps: [free(1)], seat: 2 }), line(2, 500)]);
    const one = planMoveItems(from, [{ lineId: line(1, 1).id, quantity: 2 }], { newId });
    expect(one.goes.map((l) => [l.quantity, compedQuantity(l), l.seat])).toEqual([[2, 0, null]]);
    expect(one.stay.map((l) => [l.quantity, compedQuantity(l), l.seat])).toEqual([
      [1, 1, 2],
      [1, 0, null],
    ]);
  });

  it('a ticket goes along whole, or is cut when some of it stays', () => {
    const from = bill([
      line(1, 100, 2, { ticketId: 't1' }),
      line(2, 100, 1, { ticketId: 't2' }),
      line(3, 100, 1, { ticketId: 't2' }),
      line(4, 100, 1, { status: 'pending' }),
      line(5, 100, 1, { ticketId: 't3' }),
    ]);
    const plan = planMoveItems(
      from,
      [
        { lineId: line(1, 1).id, quantity: 1 },
        { lineId: line(2, 1).id, quantity: 1 },
        { lineId: line(4, 1).id, quantity: 1 },
        { lineId: line(5, 1).id, quantity: 1 },
      ],
      { newId },
    );
    expect(plan.tickets.map((t) => [t.id, t.cutId === null])).toEqual([
      ['t1', false],
      ['t2', false],
      ['t3', true],
    ]);
    const cut = (id: string) => plan.tickets.find((t) => t.id === id)!.cutId;
    expect(plan.goes.map((l) => l.ticketId)).toEqual([cut('t1'), cut('t2'), null, 't3']);
    expect(plan.goes.map((l) => l.status)).toEqual(['sent', 'sent', 'pending', 'sent']);
  });

  it('refuses nothing chosen, too many, a void line, a line twice, a stranger and the whole bill', () => {
    const from = bill([line(1, 100, 2), line(2, 100), line(3, 100, 1, { status: 'void' })]);
    const at = (...items: [number, number][]) =>
      code(() =>
        planMoveItems(
          from,
          items.map(([n, quantity]) => ({ lineId: line(n, 1).id, quantity })),
          { newId },
        ),
      );
    expect(at([1, 1])).toBeNull();
    expect(at()).toEqual([400, 'NOTHING_CHOSEN']);
    expect(at([1, 3])).toEqual([409, 'TOO_MANY']);
    expect(at([3, 1])).toEqual([409, 'LINE_VOID']);
    expect(at([1, 1], [1, 1])).toEqual([400, 'DUPLICATE_LINE']);
    expect(at([9, 1])).toEqual([409, 'UNKNOWN_LINE']);
    expect(at([1, 2], [2, 1])).toEqual([409, 'WHOLE_BILL']);
  });

  it('the bill they come from may have no payment and no split', () => {
    const open = { id: 'a', status: 'open', orderNumber: 7, hasPayments: false, online: false };
    expect(code(() => checkTakesItems(open))).toBeNull();
    expect(code(() => checkTakesItems({ ...open, hasPayments: true }))).toEqual([
      409,
      'HAS_PAYMENTS',
    ]);
    expect(code(() => checkTakesItems({ ...open, splitAt: 'x' }))).toEqual([409, 'BILL_IS_SPLIT']);
  });
});

// ─── what a line carries, afterwards ────────────────────────────────────────

describe('a discount that went along', () => {
  const moved = () => {
    const from = bill([line(1, 1000, 4)], off(1, 'percent', 100_000));
    const into = bill([line(2, 1000)]);
    return [...into.lines, ...planJoin(from, into).lines];
  };
  const change = (lines: LineRecord[], n: number, extra: Partial<LineRecord>) =>
    lines.map((l) => (l.id === line(n, 1).id ? { ...l, ...extra } : l));

  it('gets smaller with what is given free or void, and never grows', () => {
    const lines = moved();
    const at = (extra: Partial<LineRecord>) =>
      order({ lines: change(lines, 1, extra), discount: null }).discountMinor;
    expect(at({})).toBe(400);
    expect(at({ comps: [free(1)] })).toBe(300);
    expect(at({ comps: [free(4)] })).toBe(0);
    expect(at({ status: 'void' })).toBe(0);
    expect(at({ quantity: 9 })).toBe(400);
  });

  it('never leaves a bill at nothing', () => {
    const from = bill([line(1, 100), line(2, 100)], off(1, 'percent', 995_000));
    const plan = planMoveItems(from, [{ lineId: line(1, 1).id, quantity: 1 }], { newId });
    expect(order({ lines: plan.goes, discount: null }).subtotalMinor).toBeGreaterThan(0);
    expect(order({ lines: plan.stay, discount: plan.discount }).subtotalMinor).toBeGreaterThan(0);
  });

  it('is replaced by a new discount on the whole bill, and comes off with it', () => {
    const lines = moved();
    const o = order({ lines, discount: null });
    const wanted = off(5, 'percent', 200_000);
    const plan = planDiscount(
      { lines: o.lines, discount: null, hasPayments: false, billRequested: false },
      null,
      wanted,
      { manager: true, limit: LIMIT },
    );
    expect(plan.amountMinor).toBe(1000);
    expect(
      code(() => checkRemoveDiscount({ lines, discount: null, hasPayments: false }, null)),
    ).toBeNull();
    expect(
      code(() =>
        checkRemoveDiscount({ lines: [line(1, 100)], discount: null, hasPayments: false }, null),
      ),
    ).toEqual([409, 'NO_DISCOUNT']);
  });

  it('counts towards what staff may give on the bill', () => {
    const limit = { ppm: 100_000, maxMinor: 500 };
    const from = bill([line(1, 4000)], off(1, 'percent', 100_000, { limit }));
    const into = bill([line(2, 4000)]);
    const lines = [...into.lines, ...planJoin(from, into).lines];
    const o = order({ lines, discount: null });
    const give = () =>
      planDiscount(
        { lines: o.lines, discount: null, hasPayments: false, billRequested: false },
        line(2, 1).id,
        off(2, 'percent', 100_000),
        { manager: false, limit },
      );
    expect(code(give)).toEqual([403, 'APPROVAL_REQUIRED']);
  });
});

// ─── protection ─────────────────────────────────────────────────────────────

describe('another waiter’s bill', () => {
  const now = new Date('2026-12-30T12:00:00.000Z');
  const base = {
    protect: true,
    waiter: { membershipId: 'marco', name: 'Marco Rossi' },
    online: false,
    me: 'ana',
    allowed: false,
    unlockedAt: null as Date | null,
    now,
  };
  const at = (extra: Partial<typeof base>) => code(() => checkWaiter({ ...base, ...extra }));

  it('is refused only when the venue protects bills and it is somebody else’s', () => {
    expect(at({})).toEqual([403, 'NOT_YOUR_BILL']);
    expect(() => checkWaiter(base)).toThrow(/Marco Rossi/);
    expect(at({ protect: false })).toBeNull();
    expect(at({ me: 'marco' })).toBeNull();
    expect(at({ allowed: true })).toBeNull();
    expect(at({ online: true })).toBeNull();
  });

  it('a manager’s PIN opens it for 15 minutes', () => {
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    expect(UNLOCK_MINUTES).toBe(15);
    expect(at({ unlockedAt: ago(14) })).toBeNull();
    expect(at({ unlockedAt: ago(16) })).toEqual([403, 'NOT_YOUR_BILL']);
  });
});

// ─── COPY ───────────────────────────────────────────────────────────────────

describe('COPY', () => {
  const place = {
    businessName: 'Nonna’s Kitchen',
    legalName: null,
    taxNumber: null,
    locationName: 'Camden',
    address: [],
    timezone: 'America/New_York',
  };
  const paid = (status: OrderRecord['status'], printed: string | null) =>
    receiptOf(
      buildOrder({
        order: { ...header, status, receiptPrintedAt: printed, serverName: 'Ana Costa' },
        lines: [line(1, 100)],
        payments: [],
      }),
      place,
    );
  it('is on a paid bill’s receipt that was printed before, and never on an unpaid bill', () => {
    expect(paid('paid', null).copy).toBe(false);
    expect(paid('paid', '2026-12-30T13:00:00.000Z').copy).toBe(true);
    expect(paid('open', '2026-12-30T13:00:00.000Z').copy).toBe(false);
  });
  it('the receipt names the waiter who has the bill', () => {
    expect(paid('paid', null).serverName).toBe('Ana Costa');
  });
});
