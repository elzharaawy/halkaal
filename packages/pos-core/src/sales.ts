import {
  PAYMENT_METHODS,
  type Order,
  type PaymentMethod,
  type SalesSummary,
  type SalesTotals,
} from '@tably/domain';

/** A payment or refund as the reports count it. */
export interface ReportMoney {
  readonly kind: 'payment' | 'refund';
  readonly method: PaymentMethod;
  readonly amountMinor: number;
  readonly tipMinor: number;
}

/**
 * Bills paid (net, tax per rate, gross), tips, payments and refunds by method. The X / Z report and the sales
 * report both add up with this, so the cloud, the Relay and HQ agree.
 */
export function salesTotals(input: {
  paid: readonly Order[];
  money: readonly ReportMoney[];
  /** Net and tax given back by the refunds in `money`. */
  refundParts: readonly { netMinor: number; taxMinor: number }[];
}): SalesTotals {
  const { paid, money } = input;
  const taxes = new Map<number, number>();
  for (const o of paid)
    for (const l of o.lines)
      if (l.status !== 'void') taxes.set(l.taxRatePpm, (taxes.get(l.taxRatePpm) ?? 0) + l.taxMinor);
  const netSalesMinor = paid.reduce((s, o) => s + o.subtotalMinor, 0);
  const taxMinor = paid.reduce((s, o) => s + o.taxMinor, 0);
  const taken = money.filter((p) => p.kind === 'payment');
  const given = money.filter((p) => p.kind === 'refund');
  return {
    orders: paid.length,
    covers: paid.reduce((s, o) => s + o.covers, 0),
    netSalesMinor,
    taxMinor,
    taxes: [...taxes]
      .filter(([, t]) => t > 0)
      .sort(([a], [b]) => b - a)
      .map(([ratePpm, t]) => ({ ratePpm, taxMinor: t })),
    grossSalesMinor: netSalesMinor + taxMinor,
    tipsMinor: taken.reduce((s, p) => s + p.tipMinor, 0),
    payments: PAYMENT_METHODS.map((method) => {
      const of = taken.filter((p) => p.method === method);
      return {
        method,
        count: of.length,
        amountMinor: of.reduce((s, p) => s + p.amountMinor, 0),
        tipMinor: of.reduce((s, p) => s + p.tipMinor, 0),
      };
    }),
    refunds: {
      count: given.length,
      netMinor: input.refundParts.reduce((s, r) => s + r.netMinor, 0),
      taxMinor: input.refundParts.reduce((s, r) => s + r.taxMinor, 0),
      tipMinor: given.reduce((s, p) => s + p.tipMinor, 0),
      amountMinor: given.reduce((s, p) => s + p.amountMinor + p.tipMinor, 0),
      byMethod: PAYMENT_METHODS.map((method) => {
        const of = given.filter((p) => p.method === method);
        return {
          method,
          count: of.length,
          amountMinor: of.reduce((s, p) => s + p.amountMinor + p.tipMinor, 0),
        };
      }),
    },
  };
}

/** A sale in the report: the paid order, the day of its sale entry and the hour it was paid (location time). */
export interface ReportSale {
  readonly order: Order;
  readonly day: string;
  readonly hour: number;
}

/** A refund in the report: the day of its reversing entry and what it gave back per line. */
export interface ReportRefund {
  readonly day: string;
  readonly method: PaymentMethod;
  readonly amountMinor: number;
  readonly tipMinor: number;
  readonly parts: readonly {
    menuItemId: string | null;
    quantity: number;
    netMinor: number;
    taxMinor: number;
  }[];
}

export interface ReportCategory {
  readonly id: string | null;
  readonly name: string;
}

/**
 * The sales summary of a period. Net, tax and tips after refunds equal the sale and refund entries of the same
 * days (invariant 2): `days` lists every day of the period so the chart has no gaps.
 */
export function salesSummary(input: {
  sales: readonly ReportSale[];
  refunds: readonly ReportRefund[];
  days: readonly string[];
  categoryOf: (menuItemId: string | null) => ReportCategory;
}): SalesSummary {
  const { sales, refunds } = input;
  const totals = salesTotals({
    paid: sales.map((s) => s.order),
    money: [
      ...sales.flatMap((s) => s.order.payments.filter((p) => p.kind === 'payment')),
      ...refunds.map((r) => ({ ...r, kind: 'refund' as const })),
    ],
    refundParts: refunds.flatMap((r) => r.parts),
  });

  const byDay = new Map(input.days.map((day) => [day, { day, orders: 0, netMinor: 0 }]));
  const dayOf = (day: string) => {
    let d = byDay.get(day);
    if (!d) byDay.set(day, (d = { day, orders: 0, netMinor: 0 }));
    return d;
  };
  const byHour = new Map<number, { hour: number; orders: number; netMinor: number }>();
  type Cat = SalesSummary['byCategory'][number] & { orderIds: Set<string> };
  const byCategory = new Map<string, Cat>();
  const catOf = (menuItemId: string | null) => {
    const c = input.categoryOf(menuItemId);
    const key = c.id ?? '';
    let row = byCategory.get(key);
    if (!row)
      byCategory.set(
        key,
        (row = {
          categoryId: c.id,
          name: c.name,
          orders: 0,
          units: 0,
          netMinor: 0,
          taxMinor: 0,
          grossMinor: 0,
          orderIds: new Set(),
        }),
      );
    return row;
  };

  for (const { order, day, hour } of sales) {
    const d = dayOf(day);
    d.orders += 1;
    d.netMinor += order.subtotalMinor;
    const h = byHour.get(hour) ?? { hour, orders: 0, netMinor: 0 };
    h.orders += 1;
    h.netMinor += order.subtotalMinor;
    byHour.set(hour, h);
    for (const l of order.lines) {
      if (l.status === 'void') continue;
      const c = catOf(l.menuItemId);
      c.orderIds.add(order.id);
      c.units += l.quantity;
      c.netMinor += l.netMinor;
      c.taxMinor += l.taxMinor;
    }
  }
  for (const r of refunds) {
    const d = dayOf(r.day);
    for (const p of r.parts) {
      d.netMinor -= p.netMinor;
      const c = catOf(p.menuItemId);
      c.units -= p.quantity;
      c.netMinor -= p.netMinor;
      c.taxMinor -= p.taxMinor;
    }
  }

  const netMinor = totals.netSalesMinor - totals.refunds.netMinor;
  return {
    totals,
    netMinor,
    taxMinor: totals.taxMinor - totals.refunds.taxMinor,
    tipsMinor: totals.tipsMinor - totals.refunds.tipMinor,
    averageOrderMinor: totals.orders ? Math.round(totals.netSalesMinor / totals.orders) : 0,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byHour: [...byHour.values()].sort((a, b) => a.hour - b.hour),
    byCategory: [...byCategory.values()]
      .map(({ orderIds, ...c }) => ({
        ...c,
        orders: orderIds.size,
        grossMinor: c.netMinor + c.taxMinor,
      }))
      .sort((a, b) => b.netMinor - a.netMinor || a.name.localeCompare(b.name)),
  };
}
