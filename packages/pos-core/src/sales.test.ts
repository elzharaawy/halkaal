import { computeTax, type Order, type OrderLine, type Payment } from '@tably/domain';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  mergeItems,
  mergeStaff,
  mergeSummaries,
  salesByItem,
  salesByStaff,
  salesSummary,
  salesTotals,
  type ReportInvoice,
  type ReportRefund,
  type ReportSale,
} from './sales';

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
    name: menuItemId === PIZZA ? 'Margherita' : menuItemId === WINE ? 'Chianti' : id,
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
  const voided = { ...line('v', PIZZA, 1, 999), status: 'void' as const, voidedByName: 'Ana' };
  const a = order(
    'a',
    [line('a1', PIZZA, 2, 1500), line('a2', WINE, 1, 1200), voided],
    'card',
    500,
  );
  const b = order('b', [line('b1', PIZZA, 1, 1500), line('b2', null, 1, 300)], 'cash', 0);
  const sales: ReportSale[] = [
    { order: a, day: '2026-12-01', hour: 20 },
    { order: b, day: '2026-12-02', hour: 13, channel: 'online' },
  ];
  const wineBack = computeTax(1200, RATE);
  const refunds: ReportRefund[] = [
    {
      day: '2026-12-03',
      method: 'card',
      takenByName: 'Ana',
      amountMinor: wineBack.grossMinor,
      tipMinor: 0,
      parts: [
        {
          menuItemId: WINE,
          name: 'Chianti',
          quantity: 1,
          netMinor: wineBack.netMinor,
          taxMinor: wineBack.taxMinor,
        },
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
    expect(s.averageOrderMinor).toBe(2400);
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

  it('splits by channel: in venue (the default) and online orders, refunds on the channel of their order', () => {
    expect(s.byChannel).toEqual([
      {
        channel: 'venue',
        orders: 1,
        netMinor: 4200 - 1200,
        taxMinor: a.taxMinor - wineBack.taxMinor,
        grossMinor: 4200 - 1200 + a.taxMinor - wineBack.taxMinor,
      },
      {
        channel: 'online',
        orders: 1,
        netMinor: 1800,
        taxMinor: b.taxMinor,
        grossMinor: 1800 + b.taxMinor,
      },
    ]);
  });

  it('lists items after refunds and staff by who opened, took and voided', () => {
    const items = salesByItem({ sales, refunds, categoryOf });
    expect(items.find((i) => i.menuItemId === PIZZA)).toMatchObject({
      units: 3,
      netMinor: 4500,
      categoryName: 'Pizza',
    });
    expect(items.find((i) => i.menuItemId === WINE)).toMatchObject({ units: 0, netMinor: 0 });
    expect(items.find((i) => i.menuItemId === null)).toMatchObject({
      name: 'b2',
      categoryName: 'Other',
      netMinor: 300,
    });
    const staff = salesByStaff({ sales, refunds });
    expect(staff.find((x) => x.name === 'Marco')).toMatchObject({
      orders: 2,
      covers: 4,
      netMinor: 6000,
      tipsMinor: 500,
      voids: 0,
    });
    expect(staff.find((x) => x.name === 'Ana')).toMatchObject({
      orders: 0,
      voids: 1,
      refunds: 1,
      refundedMinor: wineBack.grossMinor,
    });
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
            online: fc.boolean(),
          }),
          { maxLength: 12 },
        ),
        (rows) => {
          const sales = rows.map((r, i) => ({
            order: order(`o${i}`, [line(`l${i}`, r.wine ? WINE : PIZZA, r.qty, r.unit)], 'cash', 0),
            day: days[r.day]!,
            hour: r.hour,
            channel: r.online ? ('online' as const) : ('venue' as const),
          }));
          const refunds = rows.flatMap((r, i) => {
            if (!r.back) return [];
            const l = sales[i]!.order.lines[0]!;
            return [
              {
                day: days[3]!,
                channel: sales[i]!.channel,
                method: 'cash' as const,
                takenByName: 'Ana',
                amountMinor: l.grossMinor,
                tipMinor: 0,
                parts: [
                  {
                    menuItemId: l.menuItemId,
                    name: l.name,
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
          expect(total(sum.byChannel)).toBe(sum.netMinor);
          expect(sum.byChannel.reduce((t, c) => t + c.taxMinor, 0)).toBe(sum.taxMinor);
          expect(sum.byChannel.reduce((t, c) => t + c.orders, 0)).toBe(sum.totals.orders);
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

describe('rollups (invariant 3)', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
  it('summaries, items and staff of each day added up equal the whole range at once (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qty: fc.integer({ min: 1, max: 4 }),
            unit: fc.integer({ min: 1, max: 4000 }),
            wine: fc.boolean(),
            day: fc.integer({ min: 0, max: 2 }),
            backDay: fc.option(fc.integer({ min: 0, max: 2 })),
            tip: fc.integer({ min: 0, max: 300 }),
            hour: fc.integer({ min: 10, max: 23 }),
            online: fc.boolean(),
          }),
          { maxLength: 10 },
        ),
        (rows) => {
          const sales = rows.map((r, i) => ({
            order: order(
              `o${i}`,
              [line(`l${i}`, r.wine ? WINE : PIZZA, r.qty, r.unit)],
              i % 2 ? 'cash' : 'card',
              r.tip,
            ),
            day: days[r.day]!,
            hour: r.hour,
            channel: r.online ? ('online' as const) : ('venue' as const),
          }));
          const refunds = rows.flatMap((r, i) => {
            if (r.backDay === null) return [];
            const l = sales[i]!.order.lines[0]!;
            return [
              {
                day: days[r.backDay]!,
                channel: sales[i]!.channel,
                method: 'card' as const,
                takenByName: 'Ana',
                amountMinor: l.grossMinor,
                tipMinor: 0,
                parts: [
                  {
                    menuItemId: l.menuItemId,
                    name: l.name,
                    quantity: l.quantity,
                    netMinor: l.netMinor,
                    taxMinor: l.taxMinor,
                  },
                ],
              },
            ];
          });
          const all = salesSummary({ sales, refunds, days, categoryOf });
          const perDay = days.map((day) => {
            const input = {
              sales: sales.filter((x) => x.day === day),
              refunds: refunds.filter((x) => x.day === day),
            };
            return {
              summary: salesSummary({ ...input, days: [day], categoryOf }),
              items: salesByItem({ ...input, categoryOf }),
              staff: salesByStaff(input),
            };
          });
          expect(
            mergeSummaries(
              perDay.map((d) => d.summary),
              days,
            ),
          ).toEqual(all);
          expect(mergeItems(perDay.map((d) => d.items))).toEqual(
            salesByItem({ sales, refunds, categoryOf }),
          );
          expect(mergeStaff(perDay.map((d) => d.staff))).toEqual(salesByStaff({ sales, refunds }));
        },
      ),
    );
  });
});

describe('typed invoices in the sales', () => {
  const days = ['2026-12-01', '2026-12-02'];
  const till = order('a', [line('a1', PIZZA, 2, 1500)], 'cash', 0);
  const of = (invoices: ReportInvoice[], day = '2026-12-01') =>
    salesSummary({
      sales: [{ order: till, day, hour: 20 }],
      refunds: [],
      invoices,
      days,
      categoryOf,
    });
  const issued = { day: '2026-12-01', creditNote: false, netMinor: 97_000, taxMinor: 6_390 };
  const back = { day: '2026-12-02', creditNote: true, netMinor: -9_000, taxMinor: -799 };

  it('count in net and tax on a line of their own, never in what counts bills', () => {
    const without = of([]);
    const s = of([issued, back]);
    expect(s.netMinor).toBe(without.netMinor + 88_000);
    expect(s.taxMinor).toBe(without.taxMinor + 5_591);
    expect(s.byChannel.at(-1)).toEqual({
      channel: 'invoice',
      orders: 0,
      netMinor: 88_000,
      taxMinor: 5_591,
      grossMinor: 93_591,
    });
    expect(s.invoices).toEqual({ issued: 1, creditNotes: 1 });
    expect(s.byChannel.reduce((n, c) => n + c.netMinor, 0)).toBe(s.netMinor);
    expect(s.byDay.map((d) => d.netMinor)).toEqual([3_000 + 97_000, -9_000]);
    for (const key of ['totals', 'averageOrderMinor', 'byHour', 'byCategory'] as const)
      expect(s[key]).toEqual(without[key]);
  });

  it('leave a report without them as it was', () => {
    expect(of([])).not.toHaveProperty('invoices');
    expect(of([]).byChannel.map((c) => c.channel)).toEqual(['venue', 'online']);
  });

  it('add up over days and locations', () => {
    const merged = mergeSummaries([of([issued]), of([]), of([back])], days);
    expect(merged.invoices).toEqual({ issued: 1, creditNotes: 1 });
    expect(merged.netMinor).toBe(3 * 3_000 + 88_000);
    expect(merged.averageOrderMinor).toBe(3_000);
    expect(merged.byChannel.find((c) => c.channel === 'invoice')!.netMinor).toBe(88_000);
  });
});
