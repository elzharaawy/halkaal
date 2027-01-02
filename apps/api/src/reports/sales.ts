import { schema } from '@tably/db/pg';
import {
  daysBetween,
  SECTION_LABEL,
  type DayRollup,
  type LedgerSales,
  type PaymentMethod,
  type OrderChannel,
  type SalesSummary,
  type SectionKind,
  type SectionSales,
} from '@tably/domain';
import {
  mergeSummaries,
  salesByItem,
  salesByModifier,
  salesByStaff,
  salesSummary,
  type ReportCategory,
  type ReportInvoice,
  type ReportRefund,
  type ReportSale,
  discountRows,
} from '@tably/pos-core';
import { and, between, eq, inArray, or, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import { loadOrders } from '../routes/orders';

/*
 * Sales reports (phase 5 slices 1 and 2), read from daily rollups kept current against the books. A sale belongs to the day its sale entry is dated (the
 * order's trading day, or for a Relay sale the trading day it was paid), a refund to the day of its reversing
 * entry, a typed invoice and a credit note to the day of theirs: so the summary adds up to the books for the same days (invariant 2), which `ledgerSales` reads.
 */

const {
  creditNoteLines,
  creditNotes,
  dailySalesRollups,
  invoiceLines,
  invoices,
  journalEntries,
  locations,
  menuCategories,
  menuItems,
  onlineOrders,
  orderLines,
  orders,
  payments,
  refundLines,
} = schema;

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

/** Whose entries make up what was sold. */
const SALES_SOURCES = ['order', 'refund', 'invoice', 'credit_note'] as const;
type SalesSource = (typeof SALES_SOURCES)[number];

async function entriesOf(tx: Tx, scope: SalesScope, sourceType: SalesSource) {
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

/** `at` = when the bill was paid or the refund given. */
type Sale = ReportSale & { locationId: string; at: Date };
type Refund = ReportRefund & {
  locationId: string;
  orderId: string;
  at: Date;
  parts: readonly {
    taxRatePpm: number;
    netMinor: number;
    taxMinor: number;
    discountMinor: number;
  }[];
};

type Invoiced = ReportInvoice & {
  locationId: string;
  at: Date;
  /** Sold without tax to somebody exempt. */
  exempt: boolean;
  /** Below zero on a credit note, like its amounts. */
  parts: readonly { ratePpm: number; netMinor: number; taxMinor: number }[];
};

/** Typed invoices and credit notes with an entry on the scope's days. */
async function loadInvoiced(tx: Tx, scope: SalesScope): Promise<Invoiced[]> {
  const issued = new Map(
    (await entriesOf(tx, scope, 'invoice')).map((e) => [e.sourceId ?? '', e.day]),
  );
  const given = new Map(
    (await entriesOf(tx, scope, 'credit_note')).map((e) => [e.sourceId ?? '', e.day]),
  );
  const out: Invoiced[] = [];
  if (issued.size) {
    const ids = [...issued.keys()];
    const rows = await tx.select().from(invoices).where(inArray(invoices.id, ids));
    const lines = await tx.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, ids));
    for (const i of rows)
      out.push({
        locationId: i.locationId,
        at: i.issuedAt ?? i.createdAt,
        day: issued.get(i.id)!,
        creditNote: false,
        exempt: i.noTax,
        netMinor: i.netMinor,
        taxMinor: i.taxMinor,
        parts: lines
          .filter((l) => l.invoiceId === i.id)
          .map((l) => ({ ratePpm: l.taxRatePpm, netMinor: l.netMinor, taxMinor: l.taxMinor })),
      });
  }
  if (given.size) {
    const ids = [...given.keys()];
    const rows = await tx
      .select({ note: creditNotes, locationId: invoices.locationId, noTax: invoices.noTax })
      .from(creditNotes)
      .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
      .where(inArray(creditNotes.id, ids));
    const lines = await tx
      .select({
        noteId: creditNoteLines.creditNoteId,
        ratePpm: invoiceLines.taxRatePpm,
        netMinor: creditNoteLines.netMinor,
        taxMinor: creditNoteLines.taxMinor,
      })
      .from(creditNoteLines)
      .innerJoin(invoiceLines, eq(invoiceLines.id, creditNoteLines.invoiceLineId))
      .where(inArray(creditNoteLines.creditNoteId, ids));
    for (const { note, locationId, noTax } of rows)
      out.push({
        locationId,
        at: note.createdAt,
        day: given.get(note.id)!,
        creditNote: true,
        exempt: noTax,
        netMinor: 0 - note.netMinor,
        taxMinor: 0 - note.taxMinor,
        parts: lines
          .filter((l) => l.noteId === note.id)
          .map((l) => ({
            ratePpm: l.ratePpm,
            netMinor: 0 - l.netMinor,
            taxMinor: 0 - l.taxMinor,
          })),
      });
  }
  return out;
}

/** The scope's sales, refunds and invoices, each with its day (its entry's date) and location. */
async function loadSalesData(tx: Tx, scope: SalesScope) {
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

  const refundEntries = await entriesOf(tx, scope, 'refund');
  const dayOfRefund = new Map(refundEntries.map((e) => [e.sourceId ?? '', e.day]));
  const refundRows = dayOfRefund.size
    ? await tx
        .select()
        .from(payments)
        .where(and(inArray(payments.id, [...dayOfRefund.keys()]), eq(payments.kind, 'refund')))
    : [];

  // Orders that came from the storefront (the channel): a cloud order or one a Relay made (slice 7).
  const posIds = [...new Set([...dayOfOrder.keys(), ...refundRows.map((r) => r.orderId)])];
  const online = new Set<string>();
  if (posIds.length) {
    const rows = await tx
      .select({ orderId: onlineOrders.orderId, relayOrderId: onlineOrders.relayOrderId })
      .from(onlineOrders)
      .where(or(inArray(onlineOrders.orderId, posIds), inArray(onlineOrders.relayOrderId, posIds)));
    for (const r of rows) {
      if (r.orderId) online.add(r.orderId);
      if (r.relayOrderId) online.add(r.relayOrderId);
    }
  }
  const channelOf = (orderId: string): OrderChannel => (online.has(orderId) ? 'online' : 'venue');

  const sales: Sale[] = loaded.map((order) => {
    const at = new Date(order.closedAt ?? order.openedAt);
    return {
      order,
      locationId: order.locationId,
      at,
      day: dayOfOrder.get(order.id) ?? scope.from,
      hour: hourAt.get(order.locationId)?.(at) ?? 0,
      channel: channelOf(order.id),
    };
  });

  const partRows = refundRows.length
    ? await tx
        .select({
          paymentId: refundLines.paymentId,
          menuItemId: orderLines.menuItemId,
          name: orderLines.name,
          quantity: refundLines.quantity,
          taxRatePpm: orderLines.taxRatePpm,
          netMinor: refundLines.netMinor,
          taxMinor: refundLines.taxMinor,
          discountMinor: refundLines.discountMinor,
          modifiers: orderLines.modifiers,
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
  const refunds: Refund[] = refundRows.map((r) => ({
    locationId: r.locationId,
    orderId: r.orderId,
    at: r.createdAt,
    day: dayOfRefund.get(r.id) ?? scope.from,
    channel: channelOf(r.orderId),
    method: r.method as PaymentMethod,
    amountMinor: r.amountMinor,
    tipMinor: r.tipMinor,
    takenByName: r.takenByName,
    parts: partRows.filter((p) => p.paymentId === r.id),
  }));

  const categories = await tx
    .select({ itemId: menuItems.id, id: menuCategories.id, name: menuCategories.name })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(eq(menuItems.businessId, scope.businessId));
  const byItem = new Map(categories.map((c) => [c.itemId, { id: c.id, name: c.name }]));
  const categoryOf = (id: string | null): ReportCategory =>
    (id ? byItem.get(id) : undefined) ?? { id: null, name: 'Other' };
  return { sales, refunds, invoices: await loadInvoiced(tx, scope), categoryOf };
}

export interface TaxLine {
  locationId: string;
  ratePpm: number;
  /** Sales before tax, less refunds. */
  taxableMinor: number;
  collectedMinor: number;
  refundedMinor: number;
}

/**
 * Sales tax per location and rate from the bills, refunds, invoices and credit notes of the scope's days, and what was
 * invoiced without tax to customers who are exempt.
 */
export async function salesTaxLines(tx: Tx, scope: SalesScope) {
  const { sales, refunds, invoices: invoiced } = await loadSalesData(tx, scope);
  const rows = new Map<string, TaxLine>();
  const at = (locationId: string, ratePpm: number) => {
    const key = `${locationId}|${ratePpm}`;
    const row = rows.get(key) ?? {
      locationId,
      ratePpm,
      taxableMinor: 0,
      collectedMinor: 0,
      refundedMinor: 0,
    };
    rows.set(key, row);
    return row;
  };
  for (const s of sales)
    for (const l of s.order.lines) {
      if (l.status === 'void') continue;
      const row = at(s.locationId, l.taxRatePpm);
      row.taxableMinor += l.netMinor;
      row.collectedMinor += l.taxMinor;
    }
  for (const r of refunds)
    for (const p of r.parts) {
      const row = at(r.locationId, p.taxRatePpm);
      row.taxableMinor -= p.netMinor;
      row.refundedMinor += p.taxMinor;
    }
  const exempt = new Map<string, number>();
  for (const i of invoiced) {
    if (i.exempt) {
      exempt.set(i.locationId, (exempt.get(i.locationId) ?? 0) + i.netMinor);
      continue;
    }
    for (const p of i.parts) {
      const row = at(i.locationId, p.ratePpm);
      row.taxableMinor += p.netMinor;
      if (i.creditNote) row.refundedMinor -= p.taxMinor;
      else row.collectedMinor += p.taxMinor;
    }
  }
  return {
    rows: [...rows.values()],
    refunds: refunds.length,
    creditNotes: invoiced.filter((i) => i.creditNote).length,
    exempt: [...exempt].map(([locationId, netMinor]) => ({ locationId, netMinor })),
  };
}

/**
 * Net and tax by the part of the venue: the floor area saved on a bill when it was made (`orders.table_area`), or takeaway,
 * deliveries, online orders, bills without a table and typed invoices. Moving or renaming a table later changes no past sale. A refund comes off the
 * section its bill was made in, so the sections add up to the sales summary.
 */
export async function sectionSales(
  tx: Tx,
  scope: SalesScope,
  nameOf: ReadonlyMap<string, string>,
): Promise<SectionSales[]> {
  const { sales, refunds, invoices: invoiced } = await loadSalesData(tx, scope);
  // A bill refunded in the range may have been paid before it.
  const ids = [...new Set([...sales.map((s) => s.order.id), ...refunds.map((r) => r.orderId)])];
  const bills = ids.length
    ? await tx
        .select({ id: orders.id, type: orders.type, area: orders.tableArea })
        .from(orders)
        .where(inArray(orders.id, ids))
    : [];
  const billOf = new Map(bills.map((b) => [b.id, b]));
  const out = new Map<string, SectionSales>();
  const at = (locationId: string, orderId: string, channel: OrderChannel | undefined) => {
    const bill = billOf.get(orderId);
    const area = bill?.area ?? null;
    if (channel === 'online') return row(locationId, 'online');
    if (area !== null) return row(locationId, 'area', area);
    if (bill?.type === 'delivery') return row(locationId, 'delivery');
    return row(locationId, bill?.type === 'dine_in' ? 'no_table' : 'takeaway');
  };
  const row = (locationId: string, kind: SectionKind, area?: string) => {
    const name = kind === 'area' ? area! : SECTION_LABEL[kind];
    const key = `${locationId}|${kind}|${name}`;
    let found = out.get(key);
    if (!found)
      out.set(
        key,
        (found = {
          locationId,
          locationName: nameOf.get(locationId) ?? '',
          kind,
          name,
          orders: 0,
          covers: 0,
          netMinor: 0,
          taxMinor: 0,
        }),
      );
    return found;
  };
  for (const s of sales) {
    const row = at(s.locationId, s.order.id, s.channel);
    row.orders += 1;
    row.covers += s.order.covers;
    row.netMinor += s.order.subtotalMinor;
    row.taxMinor += s.order.taxMinor;
  }
  for (const r of refunds) {
    const row = at(r.locationId, r.orderId, r.channel);
    for (const p of r.parts) {
      row.netMinor -= p.netMinor;
      row.taxMinor -= p.taxMinor;
    }
  }
  for (const i of invoiced) {
    const r = row(i.locationId, 'invoice');
    r.netMinor += i.netMinor;
    r.taxMinor += i.taxMinor;
  }
  return [...out.values()].sort((a, b) => b.netMinor - a.netMinor || a.name.localeCompare(b.name));
}

/** Every discount on the scope's bills with its share per item, and what its refunds took back with the items. */
export async function discountsGiven(tx: Tx, scope: SalesScope) {
  const { sales, refunds } = await loadSalesData(tx, scope);
  return {
    given: sales.flatMap((s) =>
      discountRows(s.order).map((d) => ({ ...d, order: s.order, locationId: s.locationId })),
    ),
    items: sales.flatMap((s) =>
      s.order.lines
        .filter((l) => l.status !== 'void' && (l.discountMinor ?? 0) > 0)
        .map((l) => ({ name: l.name, amountMinor: l.discountMinor ?? 0 })),
    ),
    refundedMinor: refunds.reduce(
      (n, r) => n + r.parts.reduce((m, p) => m + (p.discountMinor ?? 0), 0),
      0,
    ),
  };
}

/** Modifier options sold on the scope's days, and the net sales of the same bills (invoices have no options). */
export async function modifierSales(tx: Tx, scope: SalesScope) {
  const { sales, refunds, categoryOf } = await loadSalesData(tx, scope);
  const data = { sales, refunds, categoryOf };
  return {
    modifiers: salesByModifier(data),
    netMinor: salesSummary({ ...data, days: daysBetween(scope.from, scope.to) }).netMinor,
  };
}

/** The sales summary of the scope's days, straight from orders, refunds and invoices (no rollups). */
export async function freshSalesSummary(tx: Tx, scope: SalesScope): Promise<SalesSummary> {
  const data = await loadSalesData(tx, scope);
  return salesSummary({ ...data, days: daysBetween(scope.from, scope.to) });
}

/** The scope's days as a whole, and only what had been paid or refunded by `cut` (the dashboard's comparison). */
export async function salesSummaryUpTo(tx: Tx, scope: SalesScope, cut: Date) {
  const { sales, refunds, invoices: invoiced, categoryOf } = await loadSalesData(tx, scope);
  const days = daysBetween(scope.from, scope.to);
  return {
    full: salesSummary({ sales, refunds, invoices: invoiced, categoryOf, days }),
    upTo: salesSummary({
      sales: sales.filter((s) => s.at <= cut),
      refunds: refunds.filter((r) => r.at <= cut),
      invoices: invoiced.filter((i) => i.at <= cut),
      categoryOf,
      days,
    }),
  };
}

const keyOf = (locationId: string, day: string) => `${locationId}|${day}`;

/** Each location and day of the scope that has sales or refunds, computed now. */
export async function freshRollups(tx: Tx, scope: SalesScope): Promise<Map<string, DayRollup>> {
  const { sales, refunds, invoices: invoiced, categoryOf } = await loadSalesData(tx, scope);
  const keys = new Set([
    ...sales.map((x) => keyOf(x.locationId, x.day)),
    ...refunds.map((x) => keyOf(x.locationId, x.day)),
    ...invoiced.map((x) => keyOf(x.locationId, x.day)),
  ]);
  const out = new Map<string, DayRollup>();
  for (const key of keys) {
    const day = key.slice(key.indexOf('|') + 1);
    const input = {
      sales: sales.filter((x) => keyOf(x.locationId, x.day) === key),
      refunds: refunds.filter((x) => keyOf(x.locationId, x.day) === key),
      invoices: invoiced.filter((x) => keyOf(x.locationId, x.day) === key),
    };
    out.set(key, {
      summary: salesSummary({ ...input, days: [day], categoryOf }),
      items: salesByItem({ ...input, categoryOf }),
      staff: salesByStaff(input),
    });
  }
  return out;
}

const emptyRollup = (day: string): DayRollup => ({
  summary: salesSummary({
    sales: [],
    refunds: [],
    days: [day],
    categoryOf: () => ({ id: null, name: 'Other' }),
  }),
  items: [],
  staff: [],
});

/** How many entries of sales, refunds, invoices and credit notes each location and day of the scope has. */
async function entryCounts(tx: Tx, scope: SalesScope): Promise<Map<string, number>> {
  if (scope.locations.length === 0) return new Map();
  const rows = await tx
    .select({
      locationId: journalEntries.locationId,
      day: journalEntries.entryDate,
      n: sql<number>`count(*)::int`,
    })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.businessId, scope.businessId),
        inArray(journalEntries.sourceType, [...SALES_SOURCES]),
        inArray(
          journalEntries.locationId,
          scope.locations.map((l) => l.id),
        ),
        between(journalEntries.entryDate, scope.from, scope.to),
      ),
    )
    .groupBy(journalEntries.locationId, journalEntries.entryDate);
  return new Map(rows.map((r) => [keyOf(r.locationId ?? '', r.day), Number(r.n)]));
}

/**
 * Rebuild the rollups of the given location days (all within the scope) and store them. A day whose entries are
 * gone (none left) gets an empty rollup.
 */
async function rebuild(
  tx: Tx,
  scope: SalesScope,
  stale: readonly { locationId: string; day: string }[],
  counts: Map<string, number>,
): Promise<Map<string, DayRollup>> {
  const built = new Map<string, DayRollup>();
  if (stale.length === 0) return built;
  const days = stale.map((x) => x.day).sort();
  const ids = new Set(stale.map((x) => x.locationId));
  const fresh = await freshRollups(tx, {
    ...scope,
    locations: scope.locations.filter((l) => ids.has(l.id)),
    from: days[0]!,
    to: days[days.length - 1]!,
  });
  for (const { locationId, day } of stale) {
    const key = keyOf(locationId, day);
    const data = fresh.get(key) ?? emptyRollup(day);
    await tx
      .insert(dailySalesRollups)
      .values({
        orgId: sql`app_current_org_id()`,
        businessId: scope.businessId,
        locationId,
        day,
        entries: counts.get(key) ?? 0,
        data,
      })
      .onConflictDoUpdate({
        target: [dailySalesRollups.locationId, dailySalesRollups.day],
        set: { entries: counts.get(key) ?? 0, data, builtAt: sql`now()` },
      });
    built.set(key, data);
  }
  return built;
}

/**
 * The scope's rollups, one per location and day that has sales or refunds. A rollup built from fewer (or more) entries
 * than its day has now is rebuilt first, so the answer is always current; the job (`rollStaleDays`) keeps them warm.
 */
export interface StoredRollup {
  locationId: string;
  day: string;
  data: DayRollup;
}

export async function loadRollups(tx: Tx, scope: SalesScope): Promise<StoredRollup[]> {
  if (scope.locations.length === 0) return [];
  const counts = await entryCounts(tx, scope);
  const rows = await tx
    .select({
      locationId: dailySalesRollups.locationId,
      day: dailySalesRollups.day,
      entries: dailySalesRollups.entries,
      data: dailySalesRollups.data,
    })
    .from(dailySalesRollups)
    .where(
      and(
        inArray(
          dailySalesRollups.locationId,
          scope.locations.map((l) => l.id),
        ),
        between(dailySalesRollups.day, scope.from, scope.to),
      ),
    );
  const have = new Map(rows.map((r) => [keyOf(r.locationId, r.day), r]));
  const stale: { locationId: string; day: string }[] = [];
  for (const [key, n] of counts)
    // Also rollups built before the summary had channels (phase 7): rebuilt once.
    if (have.get(key)?.entries !== n || !have.get(key)?.data.summary.byChannel) {
      const [locationId, day] = key.split('|') as [string, string];
      stale.push({ locationId, day });
    }
  for (const r of rows)
    if (!counts.has(keyOf(r.locationId, r.day)) && r.entries !== 0)
      stale.push({ locationId: r.locationId, day: r.day });
  const built = await rebuild(tx, scope, stale, counts);
  const out: StoredRollup[] = [];
  for (const key of new Set([...counts.keys(), ...have.keys()])) {
    const data = built.get(key) ?? have.get(key)?.data;
    const [locationId, day] = key.split('|') as [string, string];
    if (data && (counts.get(key) ?? 0) > 0) out.push({ locationId, day, data });
  }
  return out;
}

/** The sales summary of the scope's days, added up from the rollups. */
export async function loadSalesSummary(tx: Tx, scope: SalesScope): Promise<SalesSummary> {
  const rollups = await loadRollups(tx, scope);
  return mergeSummaries(
    rollups.map((r) => r.data.summary),
    daysBetween(scope.from, scope.to),
  );
}

/**
 * The job's part: rebuild the given stale days of one organisation (from `sales_rollup_targets()`), each location
 * with its own scope. Call inside `withTenant`.
 */
export async function rebuildDays(
  tx: Tx,
  targets: readonly { locationId: string; day: string }[],
): Promise<number> {
  if (targets.length === 0) return 0;
  const locs = await tx
    .select()
    .from(locations)
    .where(inArray(locations.id, [...new Set(targets.map((t) => t.locationId))]));
  let n = 0;
  for (const loc of locs) {
    const days = targets
      .filter((t) => t.locationId === loc.id)
      .map((t) => t.day)
      .sort();
    const scope = {
      businessId: loc.businessId,
      locations: [loc],
      from: days[0]!,
      to: days[days.length - 1]!,
    };
    const counts = await entryCounts(tx, scope);
    n += (
      await rebuild(
        tx,
        scope,
        days.map((day) => ({ locationId: loc.id, day })),
        counts,
      )
    ).size;
  }
  return n;
}

/** Revenue, sales tax (2100) and tips (2200) of the entries of sales, refunds, invoices and credit notes of the scope's days. */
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
      and je.source_type in ('order', 'refund', 'invoice', 'credit_note')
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

/**
 * One staff member's orders, net sales and tips at a location over a range, using the exact same rules and entry days as
 * `salesByStaff` (`entriesOf` + `loadOrders`), but grouped by `membershipId` so people with the same name never mix.
 */
export async function staffSalesForMember(
  tx: Tx,
  input: {
    businessId: string;
    location: { id: string; timezone: string };
    membershipId: string;
    from: string;
    to: string;
  },
): Promise<{ orders: number; netMinor: number; tipsMinor: number; paymentCount: number }> {
  const saleEntries = await entriesOf(
    tx,
    { businessId: input.businessId, locations: [input.location], from: input.from, to: input.to },
    'order',
  );
  const orderIds = [...new Set(saleEntries.map((e) => e.sourceId).filter((x): x is string => !!x))];
  if (orderIds.length === 0) return { orders: 0, netMinor: 0, tipsMinor: 0, paymentCount: 0 };

  const orderRows = await tx.select().from(orders).where(inArray(orders.id, orderIds));
  const ownRows = orderRows.filter((o) => o.openedByMembershipId === input.membershipId);
  const loadedOwn = ownRows.length ? await loadOrders(tx, ownRows) : [];
  const netMinor = loadedOwn.reduce((sum, o) => sum + o.subtotalMinor, 0);

  const tipRows = await tx
    .select({ tipMinor: payments.tipMinor })
    .from(payments)
    .where(
      and(
        inArray(payments.orderId, orderIds),
        eq(payments.kind, 'payment'),
        eq(payments.takenByMembershipId, input.membershipId),
        sql`${payments.tipMinor} > 0`,
      ),
    );
  const tipsMinor = tipRows.reduce((sum, p) => sum + p.tipMinor, 0);
  return {
    orders: ownRows.length,
    netMinor,
    tipsMinor,
    paymentCount: tipRows.length,
  };
}
