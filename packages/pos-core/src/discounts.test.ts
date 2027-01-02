import type { GivenDiscount } from '@tably/domain';
import { menuSubtotal } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkRemoveDiscount, discountRows, planDiscount } from './discounts';
import { PosError } from './errors';
import { buildOrder, type LineRecord, type OrderRecord } from './orders';
import { planRefund, receiptOf, type RefundedSoFar } from './payments';

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const header: OrderRecord = {
  id: uuid(100),
  locationId: uuid(1),
  orderNumber: 1,
  tradingDay: '2026-12-24',
  type: 'takeaway',
  status: 'open',
  tableId: null,
  covers: 1,
  note: null,
  version: 1,
  currency: 'USD',
  openedAt: '2026-12-24T12:00:00.000Z',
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
  kind: GivenDiscount['kind'],
  value: number,
  extra: Partial<GivenDiscount> = {},
): GivenDiscount => ({
  id: uuid(900 + (value % 90)),
  discountId: uuid(50),
  name: 'Regular guest',
  kind,
  value,
  includesAlcohol: true,
  reason: null,
  at: '2026-12-24T12:30:00.000Z',
  byName: 'Marco Rossi',
  approvedByName: null,
  limit: null,
  afterBill: false,
  ...extra,
});
const bill = (
  lines: LineRecord[],
  discount: GivenDiscount | null = null,
  status: OrderRecord['status'] = 'open',
) => buildOrder({ order: { ...header, status, discount }, lines, payments: [], tableName: null });

const LIMIT = { ppm: 100_000, maxMinor: 1_000 };
const plan = (
  lines: LineRecord[],
  d: GivenDiscount,
  by: { manager?: boolean; lineId?: string; on?: Partial<Parameters<typeof planDiscount>[0]> } = {},
) =>
  planDiscount(
    { lines, discount: null, hasPayments: false, billRequested: false, ...by.on },
    by.lineId ?? null,
    d,
    { manager: by.manager ?? false, limit: LIMIT },
  );
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PosError) return e.code;
    throw e;
  }
  return 'ok';
};

const arbLines = fc.array(
  fc.record({
    price: fc.integer({ min: 0, max: 20_000 }),
    quantity: fc.integer({ min: 1, max: 5 }),
    rate: fc.constantFrom(0, 40_000, 88_750),
    alcohol: fc.boolean(),
    own: fc.option(fc.integer({ min: 1, max: 999_999 }), { nil: null }),
  }),
  { minLength: 1, maxLength: 8 },
);
const arbBill = fc.record({
  lines: arbLines,
  kind: fc.constantFrom('percent' as const, 'amount' as const),
  value: fc.integer({ min: 1, max: 999_999 }),
  includesAlcohol: fc.boolean(),
  limited: fc.boolean(),
});
type Case = typeof arbBill extends fc.Arbitrary<infer T> ? T : never;
const build = (c: Case, status: OrderRecord['status'] = 'open') =>
  bill(
    c.lines.map((l, i) =>
      line(i, l.price, l.quantity, {
        taxRatePpm: l.rate,
        alcohol: l.alcohol,
        discount: l.own === null ? null : off('percent', l.own),
      }),
    ),
    off(c.kind, c.value, {
      includesAlcohol: c.includesAlcohol,
      limit: c.limited ? LIMIT : null,
    }),
    status,
  );

describe('discounts', () => {
  it('works out the order in the plan: discount before tax', () => {
    const o = bill([line(1, 1_800), line(2, 700)], off('percent', 100_000));
    expect(o).toMatchObject({ subtotalMinor: 2_250, discountMinor: 250, taxMinor: 200 });
    expect(o.totalMinor).toBe(2_450);
    expect(discountRows(o)).toMatchObject([{ label: 'Regular guest 10%', amountMinor: 250 }]);
    const receipt = receiptOf(o, {
      businessName: 'x',
      legalName: null,
      taxNumber: null,
      locationName: 'y',
      address: [],
      timezone: 'America/New_York',
    });
    // Only a delivery says where it goes.
    expect(receipt.delivery).toBeNull();
    expect(receipt).toMatchObject({
      subtotalMinor: 2_500,
      discounts: [{ label: 'Regular guest 10%', amountMinor: 250 }],
      totalMinor: 2_450,
    });
  });

  it('adds up to the cent whatever is given, and never leaves nothing to pay', () => {
    fc.assert(
      fc.property(arbBill, (c) => {
        const o = build(c);
        const sum = (f: (l: (typeof o.lines)[number]) => number) =>
          o.lines.reduce((n, l) => n + f(l), 0);
        const menu = c.lines.reduce((n, l) => n + l.price * l.quantity, 0);
        expect(menuSubtotal(o)).toBe(menu);
        expect(sum((l) => l.netMinor)).toBe(o.subtotalMinor);
        expect(sum((l) => l.discountMinor ?? 0)).toBe(o.discountMinor);
        expect(discountRows(o).reduce((n, d) => n + d.amountMinor, 0)).toBe(o.discountMinor);
        expect(o.subtotalMinor + o.taxMinor).toBe(o.totalMinor);
        for (const [i, l] of o.lines.entries()) {
          expect(l.netMinor).toBeGreaterThanOrEqual(0);
          if (c.lines[i]!.alcohol && !c.includesAlcohol) expect(l.billDiscountMinor ?? 0).toBe(0);
        }
        if (menu > 0) expect(o.subtotalMinor).toBeGreaterThan(0);
        if (c.limited)
          expect(o.lines.reduce((n, l) => n + (l.billDiscountMinor ?? 0), 0)).toBeLessThanOrEqual(
            LIMIT.maxMinor,
          );
      }),
    );
  });

  it('gives back exactly what was paid when refunded piece by piece', () => {
    fc.assert(
      fc.property(arbBill, (c) => {
        const paid = build(c, 'paid');
        const prior = new Map<string, RefundedSoFar>();
        const back = new Map<string, number>();
        let total = 0;
        let discount = 0;
        for (const l of paid.lines)
          for (let i = 0; i < l.quantity; i++) {
            const now = {
              ...paid,
              lines: paid.lines.map((x) => ({ ...x, refundedQuantity: back.get(x.id) ?? 0 })),
            };
            let p;
            try {
              p = planRefund(now, { lines: [{ lineId: l.id, quantity: 1 }] }, prior);
            } catch (e) {
              // An item that cost nothing has nothing to give back.
              if (e instanceof PosError && e.code === 'NOTHING_TO_REFUND') {
                back.set(l.id, (back.get(l.id) ?? 0) + 1);
                continue;
              }
              throw e;
            }
            const part = p.parts[0]!;
            const b = prior.get(l.id) ?? { netMinor: 0, taxMinor: 0, discountMinor: 0 };
            prior.set(l.id, {
              netMinor: b.netMinor + part.netMinor,
              taxMinor: b.taxMinor + part.taxMinor,
              discountMinor: (b.discountMinor ?? 0) + part.discountMinor,
            });
            back.set(l.id, (back.get(l.id) ?? 0) + 1);
            total += p.amountMinor;
            discount += part.discountMinor;
            expect(part.netMinor).toBeGreaterThanOrEqual(0);
            expect(part.taxMinor).toBeGreaterThanOrEqual(0);
          }
        expect(total).toBe(paid.totalMinor);
        expect(discount).toBeLessThanOrEqual(paid.discountMinor ?? 0);
      }),
    );
  });

  it('lets staff give up to the limit, all of theirs on a bill together', () => {
    const two = [line(1, 4_000), line(2, 6_000)];
    expect(plan(two, off('percent', 100_000)).amountMinor).toBe(1_000);
    expect(code(() => plan(two, off('percent', 110_000)))).toBe('APPROVAL_REQUIRED');
    expect(code(() => plan([line(1, 12_000)], off('percent', 100_000)))).toBe('APPROVAL_REQUIRED');
    expect(code(() => plan([line(1, 1_000)], off('amount', 200)))).toBe('APPROVAL_REQUIRED');
    // One item had 10% already: the bill's own on top would pass the limit.
    const had = [
      line(1, 4_000, 1, { discount: off('percent', 100_000, { limit: LIMIT }) }),
      two[1]!,
    ];
    expect(code(() => plan(had, off('percent', 100_000)))).toBe('APPROVAL_REQUIRED');
    // What a manager gave does not count against staff.
    const theirs = [line(1, 4_000, 1, { discount: off('percent', 500_000) }), two[1]!];
    expect(code(() => plan(theirs, off('percent', 100_000)))).toBe('ok');
  });

  it('never grows past the staff limit when the bill does', () => {
    const { given } = plan([line(1, 10_000)], off('percent', 100_000));
    expect(bill([line(1, 10_000), line(2, 9_000)], given).discountMinor).toBe(1_000);
  });

  it('needs a manager and a reason above the limit or by hand', () => {
    const one = [line(1, 5_000)];
    const half = off('percent', 500_000);
    expect(code(() => plan(one, half, { manager: true }))).toBe('REASON_REQUIRED');
    expect(plan(one, { ...half, reason: 'Wrong dish' }, { manager: true }).given.limit).toBeNull();
    const typed = off('percent', 10_000, { discountId: null });
    expect(code(() => plan(one, typed))).toBe('APPROVAL_REQUIRED');
    expect(code(() => plan(one, typed, { manager: true }))).toBe('REASON_REQUIRED');
  });

  it('refuses what cannot be discounted', () => {
    const wine = [line(1, 5_000, 1, { alcohol: true })];
    const dry = off('percent', 50_000, { includesAlcohol: false });
    expect(code(() => plan(wine, dry))).toBe('NOTHING_TO_DISCOUNT');
    expect(code(() => plan(wine, dry, { lineId: wine[0]!.id }))).toBe('NO_ALCOHOL');
    const pending = [line(1, 5_000, 1, { status: 'pending' })];
    expect(code(() => plan(pending, dry, { lineId: pending[0]!.id }))).toBe('LINE_PENDING');
    const one = [line(1, 200)];
    const all = off('amount', 200, { reason: 'x' });
    expect(code(() => plan(one, all, { manager: true }))).toBe('DISCOUNT_TOO_LARGE');
    expect(code(() => plan(one, dry, { on: { hasPayments: true } }))).toBe('HAS_PAYMENTS');
  });

  it('marks one given after the bill was asked for, and can be taken off until someone pays', () => {
    const one = [line(1, 5_000)];
    const d = off('percent', 50_000);
    expect(plan(one, d, { on: { billRequested: true } }).given.afterBill).toBe(true);
    const o = { lines: one, discount: d, hasPayments: false };
    expect(code(() => checkRemoveDiscount(o, null))).toBe('ok');
    expect(code(() => checkRemoveDiscount({ ...o, hasPayments: true }, null))).toBe('HAS_PAYMENTS');
    expect(code(() => checkRemoveDiscount(o, one[0]!.id))).toBe('NO_DISCOUNT');
  });
});
