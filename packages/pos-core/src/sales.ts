import {
  methodsShown,
  ORDER_CHANNELS,
  tillNetOf,
  chargedQuantity,
  type ItemSales,
  type ModifierSales,
  type OrderChannel,
  type StaffSales,
  type Order,
  type OrderLine,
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
  refundParts: readonly { netMinor: number; taxMinor: number; discountMinor?: number }[];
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
    discountsMinor: paid.reduce((s, o) => s + (o.discountMinor ?? 0), 0),
    netSalesMinor,
    taxMinor,
    taxes: [...taxes]
      .filter(([, t]) => t > 0)
      .sort(([a], [b]) => b - a)
      .map(([ratePpm, t]) => ({ ratePpm, taxMinor: t })),
    grossSalesMinor: netSalesMinor + taxMinor,
    tipsMinor: taken.reduce((s, p) => s + p.tipMinor, 0),
    payments: methodsShown((m) => taken.some((p) => p.method === m)).map((method) => {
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
      discountMinor: input.refundParts.reduce((s, r) => s + (r.discountMinor ?? 0), 0),
      tipMinor: given.reduce((s, p) => s + p.tipMinor, 0),
      amountMinor: given.reduce((s, p) => s + p.amountMinor + p.tipMinor, 0),
      byMethod: methodsShown((m) => given.some((p) => p.method === m)).map((method) => {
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
  /** Default `venue`. */
  readonly channel?: OrderChannel;
}

/** A refund in the report: the day of its reversing entry and what it gave back per line. */
export interface ReportRefund {
  readonly day: string;
  /** The channel of the refunded order (default `venue`). */
  readonly channel?: OrderChannel;
  readonly method: PaymentMethod;
  readonly amountMinor: number;
  readonly tipMinor: number;
  /** Who gave the refund. */
  readonly takenByName: string;
  readonly parts: readonly {
    menuItemId: string | null;
    /** The line's name (groups lines without a menu item). */
    name: string;
    quantity: number;
    netMinor: number;
    taxMinor: number;
    discountMinor?: number;
    /** What the refunded line was ordered with. */
    modifiers?: OrderLine['modifiers'];
  }[];
}

/** A typed invoice, or (below zero) a credit note, on the day of its entry. */
export interface ReportInvoice {
  readonly day: string;
  readonly creditNote: boolean;
  readonly netMinor: number;
  readonly taxMinor: number;
}

export interface ReportCategory {
  readonly id: string | null;
  readonly name: string;
}

/**
 * The sales summary of a period. Net, tax and tips after refunds equal the sale and refund entries of the same
 * days (invariant 2): `days` lists every day of the period so the chart has no gaps. Invoices count in net and tax, on a
 * channel of their own; orders, averages, hours, categories and payments are the till's.
 */
export function salesSummary(input: {
  sales: readonly ReportSale[];
  refunds: readonly ReportRefund[];
  invoices?: readonly ReportInvoice[];
  days: readonly string[];
  categoryOf: (menuItemId: string | null) => ReportCategory;
}): SalesSummary {
  const { sales, refunds, invoices = [] } = input;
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

  const byChannel = new Map(
    ORDER_CHANNELS.map((channel) => [channel, { channel, orders: 0, netMinor: 0, taxMinor: 0 }]),
  );
  for (const { order, channel } of sales) {
    const c = byChannel.get(channel ?? 'venue')!;
    c.orders += 1;
    for (const l of order.lines) {
      if (l.status === 'void') continue;
      c.netMinor += l.netMinor;
      c.taxMinor += l.taxMinor;
    }
  }
  for (const r of refunds) {
    const c = byChannel.get(r.channel ?? 'venue')!;
    for (const p of r.parts) {
      c.netMinor -= p.netMinor;
      c.taxMinor -= p.taxMinor;
    }
  }

  for (const { order, day, hour } of sales) {
    const d = dayOf(day);
    d.orders += 1;
    d.netMinor += order.subtotalMinor;
    const h = byHour.get(hour) ?? { hour, orders: 0, netMinor: 0 };
    h.orders += 1;
    h.netMinor += order.subtotalMinor;
    byHour.set(hour, h);
    for (const l of order.lines) {
      if (l.status === 'void' || chargedQuantity(l) === 0) continue;
      const c = catOf(l.menuItemId);
      c.orderIds.add(order.id);
      c.units += chargedQuantity(l);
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

  const invoiced = { netMinor: 0, taxMinor: 0 };
  for (const i of invoices) {
    invoiced.netMinor += i.netMinor;
    invoiced.taxMinor += i.taxMinor;
    dayOf(i.day).netMinor += i.netMinor;
  }
  const tillNet = totals.netSalesMinor - totals.refunds.netMinor;
  return {
    totals,
    netMinor: tillNet + invoiced.netMinor,
    taxMinor: totals.taxMinor - totals.refunds.taxMinor + invoiced.taxMinor,
    tipsMinor: totals.tipsMinor - totals.refunds.tipMinor,
    averageOrderMinor: totals.orders ? Math.round(tillNet / totals.orders) : 0,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byHour: [...byHour.values()].sort((a, b) => a.hour - b.hour),
    byCategory: [...byCategory.values()]
      .map(({ orderIds, ...c }) => ({
        ...c,
        orders: orderIds.size,
        grossMinor: c.netMinor + c.taxMinor,
      }))
      .sort((a, b) => b.netMinor - a.netMinor || a.name.localeCompare(b.name)),
    byChannel: [
      ...byChannel.values(),
      ...(invoices.length ? [{ channel: 'invoice' as const, orders: 0, ...invoiced }] : []),
    ].map((c) => ({ ...c, grossMinor: c.netMinor + c.taxMinor })),
    ...(invoices.length
      ? {
          invoices: {
            issued: invoices.filter((i) => !i.creditNote).length,
            creditNotes: invoices.filter((i) => i.creditNote).length,
          },
        }
      : {}),
  };
}

/** Menu items sold, after refunds; voids and what was given free left out. Lines without a menu item are grouped by name. */
export function salesByItem(input: {
  sales: readonly ReportSale[];
  refunds: readonly ReportRefund[];
  categoryOf: (menuItemId: string | null) => ReportCategory;
}): ItemSales[] {
  const out = new Map<string, ItemSales>();
  const rowOf = (menuItemId: string | null, name: string) => {
    const key = menuItemId ?? `name:${name}`;
    let row = out.get(key);
    if (!row) {
      const c = input.categoryOf(menuItemId);
      out.set(
        key,
        (row = {
          menuItemId,
          name,
          categoryId: c.id,
          categoryName: c.name,
          units: 0,
          netMinor: 0,
          taxMinor: 0,
        }),
      );
    }
    return row;
  };
  for (const { order } of input.sales)
    for (const l of order.lines) {
      if (l.status === 'void' || chargedQuantity(l) === 0) continue;
      const r = rowOf(l.menuItemId, l.name);
      r.units += chargedQuantity(l);
      r.netMinor += l.netMinor;
      r.taxMinor += l.taxMinor;
    }
  for (const refund of input.refunds)
    for (const p of refund.parts) {
      const r = rowOf(p.menuItemId, p.name);
      r.units -= p.quantity;
      r.netMinor -= p.netMinor;
      r.taxMinor -= p.taxMinor;
    }
  return sortItems([...out.values()]);
}

/**
 * Modifier options sold, after refunds; voids and what was given free left out. An option is known by its id, under the
 * name of its latest sale.
 */
export function salesByModifier(input: {
  sales: readonly ReportSale[];
  refunds: readonly ReportRefund[];
}): ModifierSales[] {
  const out = new Map<string, ModifierSales>();
  const add = (modifiers: OrderLine['modifiers'], units: number) => {
    for (const m of modifiers) {
      const row = out.get(m.optionId);
      const extraMinor = m.priceDeltaMinor * units;
      if (row) {
        row.units += units;
        row.extraMinor += extraMinor;
        // Sales come first and in order, so only they rename it.
        if (units > 0) Object.assign(row, { name: m.name, groupName: m.groupName });
      } else
        out.set(m.optionId, {
          optionId: m.optionId,
          name: m.name,
          groupName: m.groupName,
          units,
          extraMinor,
        });
    }
  };
  const inOrder = input.sales.toSorted((a, b) => a.day.localeCompare(b.day));
  for (const { order } of inOrder)
    for (const l of order.lines)
      if (l.status !== 'void' && chargedQuantity(l) > 0) add(l.modifiers, chargedQuantity(l));
  for (const r of input.refunds) for (const p of r.parts) add(p.modifiers ?? [], -p.quantity);
  return [...out.values()].sort(
    (a, b) =>
      b.extraMinor - a.extraMinor ||
      b.units - a.units ||
      a.groupName.localeCompare(b.groupName) ||
      a.name.localeCompare(b.name),
  );
}

const sortItems = (items: ItemSales[]) =>
  items.sort((a, b) => b.netMinor - a.netMinor || a.name.localeCompare(b.name));

/**
 * Sales per person: orders, covers and net (before refunds) by who opened the order, tips by who took the payment,
 * voids by who voided the line, refunds by who gave them.
 */
export function salesByStaff(input: {
  sales: readonly ReportSale[];
  refunds: readonly ReportRefund[];
}): StaffSales[] {
  const out = new Map<string, StaffSales>();
  const of = (name: string) => {
    let row = out.get(name);
    if (!row)
      out.set(
        name,
        (row = {
          name,
          orders: 0,
          covers: 0,
          netMinor: 0,
          tipsMinor: 0,
          voids: 0,
          refunds: 0,
          refundedMinor: 0,
        }),
      );
    return row;
  };
  for (const { order } of input.sales) {
    const opener = of(order.openedByName ?? 'Unknown');
    opener.orders += 1;
    opener.covers += order.covers;
    opener.netMinor += order.subtotalMinor;
    for (const p of order.payments)
      if (p.kind === 'payment' && p.tipMinor) of(p.takenByName).tipsMinor += p.tipMinor;
    for (const l of order.lines)
      if (l.status === 'void') of(l.voidedByName ?? 'Unknown').voids += 1;
  }
  for (const r of input.refunds) {
    const row = of(r.takenByName);
    row.refunds += 1;
    row.refundedMinor += r.amountMinor + r.tipMinor;
  }
  return sortStaff([...out.values()]);
}

const sortStaff = (staff: StaffSales[]) =>
  staff.sort((a, b) => b.netMinor - a.netMinor || a.name.localeCompare(b.name));

const addBy = <T, K>(rows: readonly T[], key: (r: T) => K, add: (into: T, r: T) => void) => {
  const out = new Map<K, T>();
  for (const r of rows) {
    const k = key(r);
    const have = out.get(k);
    if (have) add(have, r);
    else out.set(k, JSON.parse(JSON.stringify(r)) as T);
  }
  return [...out.values()];
};

/** Item rows of several days (or locations) added together. */
export const mergeItems = (parts: readonly (readonly ItemSales[])[]): ItemSales[] =>
  sortItems(
    addBy(
      parts.flat(),
      (r) => r.menuItemId ?? `name:${r.name}`,
      (a, b) => {
        a.units += b.units;
        a.netMinor += b.netMinor;
        a.taxMinor += b.taxMinor;
      },
    ),
  );

/** Staff rows of several days (or locations) added together. */
export const mergeStaff = (parts: readonly (readonly StaffSales[])[]): StaffSales[] =>
  sortStaff(
    addBy(
      parts.flat(),
      (r) => r.name,
      (a, b) => {
        a.orders += b.orders;
        a.covers += b.covers;
        a.netMinor += b.netMinor;
        a.tipsMinor += b.tipsMinor;
        a.voids += b.voids;
        a.refunds += b.refunds;
        a.refundedMinor += b.refundedMinor;
      },
    ),
  );

/**
 * Summaries of separate days or locations as one: what `salesSummary` gives for all their sales at once (invariant 3
 * of docs/phase-5-plan.md: rollups added up equal a fresh computation). `days` lists every day of the range.
 */
export function mergeSummaries(
  parts: readonly SalesSummary[],
  days: readonly string[],
): SalesSummary {
  const t = parts.map((p) => p.totals);
  const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
  const orders = sum(t, (x) => x.orders);
  const netSalesMinor = sum(t, (x) => x.netSalesMinor);
  const taxMinor = sum(t, (x) => x.taxMinor);
  const taxes = addBy(
    t.flatMap((x) => x.taxes),
    (r) => r.ratePpm,
    (a, b) => {
      a.taxMinor += b.taxMinor;
    },
  ).sort((a, b) => b.ratePpm - a.ratePpm);
  const totals: SalesTotals = {
    orders,
    covers: sum(t, (x) => x.covers),
    // Days rolled up before there were discounts leave it out.
    discountsMinor: sum(t, (x) => x.discountsMinor ?? 0),
    netSalesMinor,
    taxMinor,
    taxes,
    grossSalesMinor: netSalesMinor + taxMinor,
    tipsMinor: sum(t, (x) => x.tipsMinor),
    payments: methodsShown((m) =>
      t.some((x) => x.payments.some((p) => p.method === m && p.count > 0)),
    ).map((method) => {
      const of = t.flatMap((x) => x.payments.filter((p) => p.method === method));
      return {
        method,
        count: sum(of, (p) => p.count),
        amountMinor: sum(of, (p) => p.amountMinor),
        tipMinor: sum(of, (p) => p.tipMinor),
      };
    }),
    refunds: {
      count: sum(t, (x) => x.refunds.count),
      netMinor: sum(t, (x) => x.refunds.netMinor),
      taxMinor: sum(t, (x) => x.refunds.taxMinor),
      discountMinor: sum(t, (x) => x.refunds.discountMinor ?? 0),
      tipMinor: sum(t, (x) => x.refunds.tipMinor),
      amountMinor: sum(t, (x) => x.refunds.amountMinor),
      byMethod: methodsShown((m) =>
        t.some((x) => x.refunds.byMethod.some((p) => p.method === m && p.count > 0)),
      ).map((method) => {
        const of = t.flatMap((x) => x.refunds.byMethod.filter((p) => p.method === method));
        return {
          method,
          count: sum(of, (p) => p.count),
          amountMinor: sum(of, (p) => p.amountMinor),
        };
      }),
    },
  };
  const byDay = new Map(days.map((day) => [day, { day, orders: 0, netMinor: 0 }]));
  for (const d of parts.flatMap((p) => p.byDay)) {
    const have = byDay.get(d.day);
    if (have) {
      have.orders += d.orders;
      have.netMinor += d.netMinor;
    } else byDay.set(d.day, { ...d });
  }
  const netMinor = sum(parts, (p) => p.netMinor);
  const invoices = parts.flatMap((p) => p.invoices ?? []);
  return {
    totals,
    netMinor,
    taxMinor: sum(parts, (p) => p.taxMinor),
    tipsMinor: sum(parts, (p) => p.tipsMinor),
    averageOrderMinor: orders ? Math.round(sum(parts, tillNetOf) / orders) : 0,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byHour: addBy(
      parts.flatMap((p) => p.byHour),
      (h) => h.hour,
      (a, b) => {
        a.orders += b.orders;
        a.netMinor += b.netMinor;
      },
    ).sort((a, b) => a.hour - b.hour),
    byCategory: addBy(
      parts.flatMap((p) => p.byCategory),
      (c) => c.categoryId ?? '',
      (a, b) => {
        a.orders += b.orders;
        a.units += b.units;
        a.netMinor += b.netMinor;
        a.taxMinor += b.taxMinor;
        a.grossMinor += b.grossMinor;
      },
    ).sort((a, b) => b.netMinor - a.netMinor || a.name.localeCompare(b.name)),
    byChannel: [...ORDER_CHANNELS, ...(invoices.length ? (['invoice'] as const) : [])].map(
      (channel) => {
        const of = parts.flatMap((p) => (p.byChannel ?? []).filter((c) => c.channel === channel));
        return {
          channel,
          orders: sum(of, (c) => c.orders),
          netMinor: sum(of, (c) => c.netMinor),
          taxMinor: sum(of, (c) => c.taxMinor),
          grossMinor: sum(of, (c) => c.grossMinor),
        };
      },
    ),
    ...(invoices.length
      ? {
          invoices: {
            issued: sum(invoices, (i) => i.issued),
            creditNotes: sum(invoices, (i) => i.creditNotes),
          },
        }
      : {}),
  };
}
