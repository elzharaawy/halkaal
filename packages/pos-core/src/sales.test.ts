import { computeTax, type Order, type OrderLine, type Payment } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { salesSummary, salesTotals, type ReportRefund, type ReportSale } from './sales';

const RATE = 88_750;
const PIZZA = 'pizza-item';
const WINE = 'wine-item';
const categoryOf = (id: string | null) =>
  id === PIZZA
    ? { id: 'cat-pizza', name: 'Pizza' }
    : id === WINE
      ? { id: 'cat-wine', name: 'Wine' }
      : { id: null, name: 'Other' };

function line(id: string, menuItemId: string | null, quantity: number, unit: number): OrderLine {
  const tax = computeTax(unit * quantity, RATE);
  return {
    id,
    menuItemId,
    name: id,
    quantity,
    unitPriceMinor: unit,
    taxRatePpm: RATE,
    netMinor: tax.netMinor,
    taxMinor: tax.taxMinor,
    grossMinor: tax.grossMinor,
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
    refundedQuantity: 0,
  };
}

function payment(method: 'cash' | 'card', amountMinor: number, tipMinor: number): Payment {
  return {
    id: `${method}-${amountMinor}`,
    kind: 'payment',
    method,
    amountMinor,
    tipMinor,
    tenderedMinor: null,
    changeMinor: 0,
    reference: null,
    label: null,
    takenByName: 'Marco',
    reason: null,
    approvedByName: null,
    createdAt: '2026-12-01T20:00:00Z',
  };
}

function order(id: string, lines: OrderLine[], method: 'cash' | 'card', tip: number): Order {
  const live = lines.filter((l) => l.status !== 'void');
  const subtotal = live.reduce((s, l) => s + l.netMinor, 0);
  const tax = live.reduce((s, l) => s + l.taxMinor, 0);
  return {
    id,
    locationId: 'loc',
    orderNumber: 1,
    tradingDay: '2026-12-01',
    type: 'dine_in',
    status: 'paid',
    tableId: null,
    tableName: null,
    covers: 2,
    note: null,
    version: 1,
    currency: 'USD',
    openedAt: '2026-12-01T19:00:00Z',
    openedByName: 'Marco',
    closedAt: '2026-12-01T20:00:00Z',
    lines,
    subtotalMinor: subtotal,
    taxMinor: tax,
    totalMinor: subtotal + tax,
    pendingCount: 0,
    payments: [payment(method, subtotal + tax, tip)],
    paidMinor: subtotal + tax,
    tipsMinor: tip,
    refundedMinor: 0,
    refundedTipsMinor: 0,
    balanceMinor: 0,
  };
}

describe('salesSummary', () => {
  const voided = { ...line('v', PIZZA, 1, 999), status: 'void' as const };
  const a = order(
    'a',
    [line('a1', PIZZA, 2, 1500), line('a2', WINE, 1, 1200), voided],
    'card',
    500,
  );
  const b = order('b', [line('b1', PIZZA, 1, 1500), line('b2', null, 1, 300)], 'cash', 0);
  const sales: ReportSale[] = [
    { order: a, day: '2026-12-01', hour: 20 },
    { order: b, day: '2026-12-02', hour: 13 },
  ];
  const wineBack = computeTax(1200, RATE);
  const refunds: ReportRefund[] = [
    {
      day: '2026-12-03',
      method: 'card',
      amountMinor: wineBack.grossMinor,
      tipMinor: 0,
      parts: [
        { menuItemId: WINE, quantity: 1, netMinor: wineBack.netMinor, taxMinor: wineBack.taxMinor },
      ],
    },
  ];
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
  const s = salesSummary({ sales, refunds, days, categoryOf });

  it('adds up sales, tips and refunds like the Z report, voids left out', () => {
    expect(s.totals.orders).toBe(2);
    expect(s.totals.covers).toBe(4);
    expect(s.totals.netSalesMinor).toBe(3000 + 1200 + 1500 + 300);
    expect(s.totals.tipsMinor).toBe(500);
    expect(s.totals.refunds.count).toBe(1);
    expect(s.netMinor).toBe(6000 - 1200);
    expect(s.taxMinor).toBe(a.taxMinor + b.taxMinor - wineBack.taxMinor);
    expect(s.tipsMinor).toBe(500);
    expect(s.averageOrderMinor).toBe(3000);
    expect(s.totals.payments.find((p) => p.method === 'card')?.amountMinor).toBe(a.totalMinor);
  });

  it('spreads by day (every day, refunds on their own day), by hour and by category', () => {
    expect(s.byDay).toEqual([
      { day: '2026-12-01', orders: 1, netMinor: 4200 },
      { day: '2026-12-02', orders: 1, netMinor: 1800 },
      { day: '2026-12-03', orders: 0, netMinor: -1200 },
      { day: '2026-12-04', orders: 0, netMinor: 0 },
    ]);
    expect(s.byHour.map((h) => h.hour)).toEqual([13, 20]);
    const pizza = s.byCategory.find((c) => c.name === 'Pizza');
    expect(pizza).toMatchObject({ orders: 2, units: 3, netMinor: 4500 });
    expect(s.byCategory.find((c) => c.name === 'Wine')).toMatchObject({ units: 0, netMinor: 0 });
    expect(s.byCategory.find((c) => c.name === 'Other')?.categoryId).toBeNull();
  });

  it('days, hours and categories each add up to the totals (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qty: fc.integer({ min: 1, max: 5 }),
            unit: fc.integer({ min: 1, max: 5000 }),
            wine: fc.boolean(),
            day: fc.integer({ min: 0, max: 3 }),
            hour: fc.integer({ min: 0, max: 23 }),
            back: fc.boolean(),
          }),
          { maxLength: 12 },
        ),
        (rows) => {
          const sales = rows.map((r, i) => ({
            order: order(`o${i}`, [line(`l${i}`, r.wine ? WINE : PIZZA, r.qty, r.unit)], 'cash', 0),
            day: days[r.day]!,
            hour: r.hour,
          }));
          const refunds = rows.flatMap((r, i) => {
            if (!r.back) return [];
            const l = sales[i]!.order.lines[0]!;
            return [
              {
                day: days[3]!,
                method: 'cash' as const,
                amountMinor: l.grossMinor,
                tipMinor: 0,
                parts: [
                  {
                    menuItemId: l.menuItemId,
                    quantity: l.quantity,
                    netMinor: l.netMinor,
                    taxMinor: l.taxMinor,
                  },
                ],
              },
            ];
          });
          const sum = salesSummary({ sales, refunds, days, categoryOf });
          const total = (xs: { netMinor: number }[]) => xs.reduce((t, x) => t + x.netMinor, 0);
          expect(total(sum.byDay)).toBe(sum.netMinor);
          expect(total(sum.byCategory)).toBe(sum.netMinor);
          expect(total(sum.byHour)).toBe(sum.totals.netSalesMinor);
          expect(sum.byCategory.reduce((t, c) => t + c.taxMinor, 0)).toBe(sum.taxMinor);
        },
      ),
    );
  });
});

describe('salesTotals', () => {
  it('lists every payment method, even unused', () => {
    const t = salesTotals({ paid: [], money: [], refundParts: [] });
    expect(t.payments.map((p) => p.method)).toEqual(['cash', 'card']);
    expect(t.grossSalesMinor).toBe(0);
  });
});
