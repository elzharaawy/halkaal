import { schema } from '@tably/db/pg';
import {
  daysBetween,
  type LedgerSales,
  type PaymentMethod,
  type SalesSummary,
} from '@tably/domain';
import { salesSummary, type ReportRefund } from '@tably/pos-core';
import { and, between, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import { loadOrders } from '../routes/orders';

/*
 * Sales reports (phase 5 slice 1), computed on demand. A sale belongs to the day its sale entry is dated (the
 * order's trading day, or for a Relay sale the trading day it was paid), a refund to the day of its reversing
 * entry: so the summary adds up to the books for the same days (invariant 2), which `ledgerSales` reads.
 */

const { journalEntries, menuCategories, menuItems, orderLines, orders, payments, refundLines } =
  schema;

export interface SalesScope {
  businessId: string;
  /** Locations of the business, with their time zone for the hour a bill was paid. */
  locations: readonly { id: string; timezone: string }[];
  from: string;
  to: string;
}

function hourIn(timezone: string) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    hourCycle: 'h23',
  });
  return (at: Date) => Number(f.format(at)) % 24;
}

async function entriesOf(tx: Tx, scope: SalesScope, sourceType: 'order' | 'refund') {
  if (scope.locations.length === 0) return [];
  return tx
    .select({ sourceId: journalEntries.sourceId, day: journalEntries.entryDate })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.businessId, scope.businessId),
        eq(journalEntries.sourceType, sourceType),
        inArray(
          journalEntries.locationId,
          scope.locations.map((l) => l.id),
        ),
        between(journalEntries.entryDate, scope.from, scope.to),
      ),
    );
}

/** The sales summary of the scope's days. */
export async function loadSalesSummary(tx: Tx, scope: SalesScope): Promise<SalesSummary> {
  const saleEntries = await entriesOf(tx, scope, 'order');
  const dayOfOrder = new Map(saleEntries.map((e) => [e.sourceId ?? '', e.day]));
  const orderRows = dayOfOrder.size
    ? await tx
        .select()
        .from(orders)
        .where(inArray(orders.id, [...dayOfOrder.keys()]))
    : [];
  const loaded = await loadOrders(tx, orderRows);
  const hourAt = new Map(scope.locations.map((l) => [l.id, hourIn(l.timezone)]));
  const sales = loaded.map((order) => ({
    order,
    day: dayOfOrder.get(order.id) ?? scope.from,
    hour: hourAt.get(order.locationId)?.(new Date(order.closedAt ?? order.openedAt)) ?? 0,
  }));

  const refundEntries = await entriesOf(tx, scope, 'refund');
  const dayOfRefund = new Map(refundEntries.map((e) => [e.sourceId ?? '', e.day]));
  const refundRows = dayOfRefund.size
    ? await tx
        .select()
        .from(payments)
        .where(and(inArray(payments.id, [...dayOfRefund.keys()]), eq(payments.kind, 'refund')))
    : [];
  const partRows = refundRows.length
    ? await tx
        .select({
          paymentId: refundLines.paymentId,
          menuItemId: orderLines.menuItemId,
          quantity: refundLines.quantity,
          netMinor: refundLines.netMinor,
          taxMinor: refundLines.taxMinor,
        })
        .from(refundLines)
        .innerJoin(orderLines, eq(orderLines.id, refundLines.orderLineId))
        .where(
          inArray(
            refundLines.paymentId,
            refundRows.map((r) => r.id),
          ),
        )
    : [];
  const refunds: ReportRefund[] = refundRows.map((r) => ({
    day: dayOfRefund.get(r.id) ?? scope.from,
    method: r.method as PaymentMethod,
    amountMinor: r.amountMinor,
    tipMinor: r.tipMinor,
    parts: partRows.filter((p) => p.paymentId === r.id),
  }));

  const categories = await tx
    .select({ itemId: menuItems.id, id: menuCategories.id, name: menuCategories.name })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(eq(menuItems.businessId, scope.businessId));
  const categoryOf = new Map(categories.map((c) => [c.itemId, { id: c.id, name: c.name }]));

  return salesSummary({
    sales,
    refunds,
    days: daysBetween(scope.from, scope.to),
    categoryOf: (id) => (id ? categoryOf.get(id) : undefined) ?? { id: null, name: 'Other' },
  });
}

/** Revenue, sales tax (2100) and tips (2200) of the sale and refund entries of the scope's days. */
export async function ledgerSales(tx: Tx, scope: SalesScope): Promise<LedgerSales> {
  if (scope.locations.length === 0) return { netMinor: 0, taxMinor: 0, tipsMinor: 0 };
  const ids = sql.join(
    scope.locations.map((l) => sql`${l.id}::uuid`),
    sql`, `,
  );
  const rows = await tx.execute<{
    net: string | null;
    tax: string | null;
    tips: string | null;
  }>(sql`
    select
      sum(case when a.type = 'revenue' then jl.credit_minor - jl.debit_minor end) as net,
      sum(case when a.code = '2100' then jl.credit_minor - jl.debit_minor end) as tax,
      sum(case when a.code = '2200' then jl.credit_minor - jl.debit_minor end) as tips
    from journal_entries je
    join journal_lines jl on jl.entry_id = je.id
    join accounts a on a.id = jl.account_id
    where je.business_id = ${scope.businessId}
      and je.source_type in ('order', 'refund')
      and je.location_id in (${ids})
      and je.entry_date between ${scope.from} and ${scope.to}`);
  const r = rows.rows[0];
  return {
    netMinor: Number(r?.net ?? 0),
    taxMinor: Number(r?.tax ?? 0),
    tipsMinor: Number(r?.tips ?? 0),
  };
}

export const matchesLedger = (s: SalesSummary, l: LedgerSales) =>
  s.netMinor === l.netMinor && s.taxMinor === l.taxMinor && s.tipsMinor === l.tipsMinor;
