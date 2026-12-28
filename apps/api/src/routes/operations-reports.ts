import { schema } from '@tably/db/pg';
import {
  addDays,
  compareVersions,
  complimentaryReportSchema,
  complimentarySummary,
  computeTax,
  coversReportSchema,
  coversSummary,
  daysBetween,
  discountsReportSchema,
  discountTotals,
  errorResponseSchema,
  kitchenReportSchema,
  kitchenReprintsReportSchema,
  kitchenSummary,
  operationsQuerySchema,
  previousPeriod,
  REPRINTS_RELAY_VERSION,
  reprintsSummary,
  tableOrdersReportSchema,
  tableOrdersSummary,
  ticketStats,
  tradingDay,
  uuidSchema,
  voidsRefundsReportSchema,
  type ComplimentaryReport,
  type CoversReport,
  type DiscountsReport,
  type KitchenReport,
  type KitchenReprintsReport,
  type ReportTicket,
  type TableOrdersReport,
  type VoidsRefundsReport,
} from '@tably/domain';
import { compsOf } from '@tably/pos-core';
import { and, asc, between, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withTenant, type Db, type Tx } from '../db';
import { expireTableRequests } from '../online/table-requests';
import { DISCOUNT_ACCOUNT } from '../ledger/postings';
import { discountsGiven } from '../reports/sales';
import { COMPLIMENTARY_ACCOUNT } from '../stock/deduct';
import { scopeOf } from './reports';

const {
  accounts,
  devices,
  diningTables,
  journalEntries,
  journalLines,
  kitchenReprints,
  kitchenStations,
  kitchenTickets,
  orderLines,
  orders,
  payments,
  refundLines,
  relayStreams,
  tableRequests,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const params = z.object({ businessId: uuidSchema });

type Loc = Awaited<ReturnType<typeof scopeOf>>[number];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Weekday (0 = Sunday) and hour of a moment in a time zone. */
function clockIn(timeZone: string) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  });
  return (at: Date) => {
    const parts = f.formatToParts(at);
    const weekday = WEEKDAYS.indexOf(parts.find((p) => p.type === 'weekday')?.value ?? 'Sun');
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
    return { weekday: Math.max(0, weekday), hour };
  };
}

/**
 * The moments to read for trading days `from`..`to`: two days either side covers every time zone and rollover hour;
 * each row is then kept only if its own location's trading day is in the range.
 */
const windowOf = (from: string, to: string) => ({
  start: new Date(`${addDays(from, -2)}T00:00:00Z`),
  end: new Date(`${addDays(to, 3)}T00:00:00Z`),
});

const inRange = (locs: readonly Loc[], from: string, to: string) => {
  const byId = new Map(locs.map((l) => [l.id, l]));
  return (locationId: string, at: Date) => {
    const loc = byId.get(locationId);
    if (!loc) return false;
    const day = tradingDay(at, loc.timezone, loc.dayRolloverHour);
    return day >= from && day <= to;
  };
};

const header = (businessId: string, locs: readonly Loc[], from: string, to: string) => ({
  businessId,
  locations: locs.map((l) => ({ id: l.id, name: l.name })),
  from,
  to,
});

/** Bumped tickets of the locations whose send falls on the trading days, with station, weekday and hour. */
async function bumpedTickets(
  tx: Tx,
  locs: readonly Loc[],
  from: string,
  to: string,
): Promise<ReportTicket[]> {
  const { start, end } = windowOf(from, to);
  const rows = await tx
    .select({
      locationId: kitchenTickets.locationId,
      stationId: kitchenTickets.stationId,
      stationName: kitchenStations.name,
      sentAt: kitchenTickets.sentAt,
      doneAt: kitchenTickets.doneAt,
    })
    .from(kitchenTickets)
    .leftJoin(kitchenStations, eq(kitchenStations.id, kitchenTickets.stationId))
    .where(
      and(
        inArray(
          kitchenTickets.locationId,
          locs.map((l) => l.id),
        ),
        isNotNull(kitchenTickets.doneAt),
        between(kitchenTickets.sentAt, start, end),
      ),
    );
  const keep = inRange(locs, from, to);
  const clocks = new Map(locs.map((l) => [l.id, clockIn(l.timezone)]));
  return rows
    .filter((r) => keep(r.locationId, r.sentAt))
    .map((r) => ({
      stationId: r.stationId,
      stationName: r.stationName ?? 'No station',
      seconds: Math.max(0, Math.round((r.doneAt!.getTime() - r.sentAt.getTime()) / 1000)),
      ...clocks.get(r.locationId)!(r.sentAt),
    }));
}

/**
 * Operations reports (phase 5 slice 3): kitchen times, covers and table turns, voids and refunds, from the
 * operational records. `reports:read` in the member's scope, like the sales reports.
 */
export const operationsReportRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const read = app.requirePermission('reports:read');

  app.get(
    '/businesses/:businessId/kitchen-times',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Kitchen ticket times (sent to bumped) per station and hour, with the late share',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: kitchenReportSchema, ...errors },
      },
    },
    async (req): Promise<KitchenReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const locs = await scopeOf(tx, req.user, req.params.businessId, req.query);
        const tickets = await bumpedTickets(tx, locs, from, to);
        const prev = previousPeriod(from, to);
        const before = await bumpedTickets(tx, locs, prev.from, prev.to);
        return {
          ...header(req.params.businessId, locs, from, to),
          ...kitchenSummary(tickets),
          previousAverageSeconds: before.length
            ? ticketStats(before.map((t) => t.seconds)).averageSeconds
            : null,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/covers',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Covers, time at the table and table turns of the paid bills, per trading day',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: coversReportSchema, ...errors },
      },
    },
    async (req): Promise<CoversReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const locs = await scopeOf(tx, req.user, req.params.businessId, req.query);
        const ids = locs.map((l) => l.id);
        const bills = await tx
          .select({
            locationId: orders.locationId,
            day: orders.tradingDay,
            covers: orders.covers,
            tableId: orders.tableId,
            openedAt: orders.openedAt,
            closedAt: orders.closedAt,
          })
          .from(orders)
          .where(
            and(
              inArray(orders.locationId, ids),
              eq(orders.status, 'paid'),
              between(orders.tradingDay, from, to),
            ),
          );
        const tables = await tx
          .select({ id: diningTables.id })
          .from(diningTables)
          .where(and(inArray(diningTables.locationId, ids), eq(diningTables.isActive, true)));
        const clocks = new Map(locs.map((l) => [l.id, clockIn(l.timezone)]));
        return {
          ...header(req.params.businessId, locs, from, to),
          ...coversSummary(
            bills.map((b) => ({
              day: b.day,
              covers: b.covers,
              table: b.tableId !== null,
              seconds: Math.max(
                0,
                Math.round(((b.closedAt ?? b.openedAt).getTime() - b.openedAt.getTime()) / 1000),
              ),
              hour: clocks.get(b.locationId)!(b.openedAt).hour,
            })),
            daysBetween(from, to),
            tables.length,
          ),
        };
      }),
  );

  app.get(
    '/businesses/:businessId/voids-refunds',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Voided items and refunds with their reasons, who did them and who approved',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: voidsRefundsReportSchema, ...errors },
      },
    },
    async (req): Promise<VoidsRefundsReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const locs = await scopeOf(tx, req.user, req.params.businessId, req.query);
        const ids = locs.map((l) => l.id);
        const { start, end } = windowOf(from, to);
        const keep = inRange(locs, from, to);

        const voided = (
          await tx
            .select({
              locationId: orders.locationId,
              orderId: orders.id,
              orderNumber: orders.orderNumber,
              line: orderLines,
            })
            .from(orderLines)
            .innerJoin(orders, eq(orders.id, orderLines.orderId))
            .where(
              and(
                inArray(orders.locationId, ids),
                eq(orderLines.status, 'void'),
                between(orderLines.voidedAt, start, end),
              ),
            )
        ).filter((r) => r.line.voidedAt && keep(r.locationId, r.line.voidedAt));

        const given = (
          await tx
            .select({ payment: payments, orderNumber: orders.orderNumber })
            .from(payments)
            .innerJoin(orders, eq(orders.id, payments.orderId))
            .where(
              and(
                inArray(payments.locationId, ids),
                eq(payments.kind, 'refund'),
                between(payments.createdAt, start, end),
              ),
            )
        ).filter((r) => keep(r.payment.locationId, r.payment.createdAt));
        const parts = given.length
          ? await tx
              .select({
                paymentId: refundLines.paymentId,
                name: orderLines.name,
                quantity: refundLines.quantity,
              })
              .from(refundLines)
              .innerJoin(orderLines, eq(orderLines.id, refundLines.orderLineId))
              .where(
                inArray(
                  refundLines.paymentId,
                  given.map((g) => g.payment.id),
                ),
              )
              .orderBy(asc(orderLines.createdAt))
          : [];
        // "Whole bill" when a refund gives back every item of the bill.
        const billLines = given.length
          ? await tx
              .select({ orderId: orderLines.orderId, quantity: orderLines.quantity })
              .from(orderLines)
              .where(
                and(
                  inArray(
                    orderLines.orderId,
                    given.map((g) => g.payment.orderId),
                  ),
                  eq(orderLines.status, 'sent'),
                ),
              )
          : [];
        const units = (orderId: string) =>
          billLines.filter((l) => l.orderId === orderId).reduce((s, l) => s + l.quantity, 0);

        const zoneOf = (id: string) => locs.find((l) => l.id === id)!.timezone;
        const rows: VoidsRefundsReport['rows'] = [
          ...voided.map(({ line, orderId, orderNumber, locationId }) => ({
            kind: 'void' as const,
            at: line.voidedAt!.toISOString(),
            timezone: zoneOf(locationId),
            orderId,
            orderNumber,
            what: `${line.name} × ${line.quantity}`,
            amountMinor: computeTax(line.unitPriceMinor * line.quantity, line.taxRatePpm)
              .grossMinor,
            reason: line.voidReason,
            byName: line.voidedByName ?? 'Unknown',
            approvedByName: line.voidApprovedByName,
          })),
          ...given.map(({ payment, orderNumber }) => {
            const of = parts.filter((p) => p.paymentId === payment.id);
            const back = of.reduce((s, p) => s + p.quantity, 0);
            return {
              kind: 'refund' as const,
              at: payment.createdAt.toISOString(),
              timezone: zoneOf(payment.locationId),
              orderId: payment.orderId,
              orderNumber,
              what:
                back > 0 && back >= units(payment.orderId)
                  ? 'Whole bill'
                  : of
                      // 0: the rest of the item went back another way, and is counted there.
                      .map((p) =>
                        p.quantity > 0 ? `${p.name} × ${p.quantity}` : `Part of ${p.name}`,
                      )
                      .join(', ') || 'Tip only',
              amountMinor: payment.amountMinor + payment.tipMinor,
              reason: payment.reason,
              byName: payment.takenByName,
              approvedByName: payment.approvedByName,
            };
          }),
        ].sort((a, b) => b.at.localeCompare(a.at));
        const voids = rows.filter((r) => r.kind === 'void');
        const refunds = rows.filter((r) => r.kind === 'refund');
        return {
          ...header(req.params.businessId, locs, from, to),
          voids: { count: voids.length, amountMinor: voids.reduce((s, r) => s + r.amountMinor, 0) },
          refunds: {
            count: refunds.length,
            amountMinor: refunds.reduce((s, r) => s + r.amountMinor, 0),
          },
          approved: rows.filter((r) => r.approvedByName !== null).length,
          rows,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/complimentary',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary:
          'What was given free, by item, reason and staff member, on the days its bills closed',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: complimentaryReportSchema, ...errors },
      },
    },
    async (req): Promise<ComplimentaryReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const locs = await scopeOf(tx, req.user, req.params.businessId, req.query);
        const ids = locs.map((l) => l.id);
        const { start, end } = windowOf(from, to);
        const keep = inRange(locs, from, to);
        const lines = (
          await tx
            .select({
              locationId: orders.locationId,
              orderId: orders.id,
              orderNumber: orders.orderNumber,
              closedAt: orders.closedAt,
              line: orderLines,
            })
            .from(orderLines)
            .innerJoin(orders, eq(orders.id, orderLines.orderId))
            .where(
              and(
                inArray(orders.locationId, ids),
                eq(orders.status, 'paid'),
                between(orders.closedAt, start, end),
                ne(orderLines.status, 'void'),
                sql`jsonb_array_length(${orderLines.comps}) > 0`,
              ),
            )
        ).filter((r) => r.closedAt && keep(r.locationId, r.closedAt));
        const rows = lines
          .flatMap(({ line, locationId, orderId, orderNumber }) =>
            compsOf([line]).map((c) => ({
              at: c.at,
              timezone: locs.find((l) => l.id === locationId)!.timezone,
              orderId,
              orderNumber,
              item: c.name,
              quantity: c.quantity,
              amountMinor: c.amountMinor,
              reason: c.reason,
              byName: c.byName,
              approvedByName: c.approvedByName,
            })),
          )
          .sort((a, b) => b.at.localeCompare(a.at));
        const [cost] = await tx
          .select({
            minor: sql<string>`coalesce(sum(${journalLines.debitMinor} - ${journalLines.creditMinor}), 0)`,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(
            and(
              inArray(journalEntries.locationId, ids),
              eq(accounts.code, COMPLIMENTARY_ACCOUNT),
              between(journalEntries.entryDate, from, to),
            ),
          );
        return {
          ...header(req.params.businessId, locs, from, to),
          ...complimentarySummary(rows),
          costMinor: Number(cost?.minor ?? 0),
          rows,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/discounts-given',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary:
          'Discounts by name, item, staff member and approver, on the days the sales are dated; adds up to account 4900',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: discountsReportSchema, ...errors },
      },
    },
    async (req): Promise<DiscountsReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const { businessId } = req.params;
        const locs = await scopeOf(tx, req.user, businessId, req.query);
        const { given, items, refundedMinor } = await discountsGiven(tx, {
          businessId,
          locations: locs,
          from,
          to,
        });
        const rows = given
          .map((d) => ({
            at: d.given.at,
            timezone: locs.find((l) => l.id === d.locationId)!.timezone,
            orderId: d.order.id,
            orderNumber: d.order.orderNumber,
            discount: d.label,
            item: d.line?.name ?? null,
            amountMinor: d.amountMinor,
            reason: d.given.reason,
            byName: d.given.byName,
            approvedByName: d.given.approvedByName,
            afterBill: d.given.afterBill,
          }))
          .sort((a, b) => b.at.localeCompare(a.at));
        const [ledger] = await tx
          .select({
            minor: sql<string>`coalesce(sum(${journalLines.debitMinor} - ${journalLines.creditMinor}), 0)`,
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(
            and(
              inArray(
                journalEntries.locationId,
                locs.map((l) => l.id),
              ),
              eq(accounts.code, DISCOUNT_ACCOUNT),
              inArray(journalEntries.sourceType, ['order', 'refund']),
              between(journalEntries.entryDate, from, to),
            ),
          );
        const by = (name: (r: (typeof rows)[number]) => string | null) =>
          discountTotals(
            rows.flatMap((r) => {
              const n = name(r);
              return n === null ? [] : [{ name: n, amountMinor: r.amountMinor }];
            }),
          );
        const givenMinor = rows.reduce((n, r) => n + r.amountMinor, 0);
        return {
          ...header(businessId, locs, from, to),
          givenMinor,
          refundedMinor,
          amountMinor: givenMinor - refundedMinor,
          ledgerMinor: Number(ledger?.minor ?? 0),
          bills: new Set(rows.map((r) => r.orderId)).size,
          afterBill: rows.filter((r) => r.afterBill).length,
          byDiscount: by((r) => r.discount),
          byItem: discountTotals(items),
          byStaff: by((r) => r.byName),
          byApprover: by((r) => r.approvedByName),
          rows,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/table-orders-report',
    {
      preHandler: app.requirePermission('reports:table_orders'),
      config: { feature: 'storefront' },
      schema: {
        tags: ['reports'],
        summary:
          'Orders guests sent from their tables, by the trading day they were sent: who answered, how fast, on which bill',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: tableOrdersReportSchema, ...errors },
      },
    },
    async (req): Promise<TableOrdersReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const locs = await scopeOf(tx, req.user, req.params.businessId, req.query);
        for (const l of locs) await expireTableRequests(tx, l.id);
        const { start, end } = windowOf(from, to);
        const keep = inRange(locs, from, to);
        const found = await tx
          .select({ r: tableRequests, orderNumber: orders.orderNumber })
          .from(tableRequests)
          .leftJoin(orders, eq(orders.id, tableRequests.orderId))
          .where(
            and(
              inArray(
                tableRequests.locationId,
                locs.map((l) => l.id),
              ),
              between(tableRequests.createdAt, start, end),
            ),
          )
          .orderBy(desc(tableRequests.createdAt), desc(tableRequests.id));
        const rows = found
          .filter(({ r }) => keep(r.locationId, r.createdAt))
          .map(({ r, orderNumber }): TableOrdersReport['rows'][number] => {
            const loc = locs.find((l) => l.id === r.locationId)!;
            const answered = r.status === 'accepted' || r.status === 'rejected';
            return {
              id: r.id,
              at: r.createdAt.toISOString(),
              timezone: loc.timezone,
              locationName: loc.name,
              tableName: r.tableName,
              items: r.lines.map((l) => `${l.quantity} × ${l.name}`).join(', '),
              totalMinor: r.totalMinor,
              status: r.status as TableOrdersReport['rows'][number]['status'],
              rejectReason: r.rejectReason,
              byName: r.decidedByName,
              seconds:
                answered && r.decidedAt
                  ? Math.max(0, Math.round((r.decidedAt.getTime() - r.createdAt.getTime()) / 1000))
                  : null,
              orderId: r.orderId,
              orderNumber,
              billMissing: r.status === 'accepted' && r.orderId === null,
            };
          });
        return {
          ...header(req.params.businessId, locs, from, to),
          ...tableOrdersSummary(rows),
          rows,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/kitchen-reprints',
    {
      preHandler: app.requirePermission('reports:kitchen_reprints'),
      schema: {
        tags: ['reports'],
        summary:
          'Kitchen tickets printed again, by trading day: who, on which tablet, for which order, and why',
        security: bearer,
        params,
        querystring: operationsQuerySchema,
        response: { 200: kitchenReprintsReportSchema, ...errors },
      },
    },
    async (req): Promise<KitchenReprintsReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const locs = await scopeOf(tx, req.user, req.params.businessId, req.query);
        const ids = locs.map((l) => l.id);
        const found = await tx
          .select({ r: kitchenReprints, order: orders.id })
          .from(kitchenReprints)
          .leftJoin(orders, eq(orders.id, kitchenReprints.orderId))
          .where(
            and(
              inArray(kitchenReprints.locationId, ids),
              between(kitchenReprints.tradingDay, from, to),
            ),
          )
          .orderBy(desc(kitchenReprints.printedAt), desc(kitchenReprints.id));
        const rows = found.map(({ r, order }): KitchenReprintsReport['rows'][number] => {
          const loc = locs.find((l) => l.id === r.locationId)!;
          return {
            id: r.id,
            at: r.printedAt.toISOString(),
            timezone: loc.timezone,
            locationName: loc.name,
            orderId: r.orderId,
            orderNumber: r.orderNumber,
            tableName: r.tableName,
            stationName: r.stationName,
            items: r.items.map((i) => `${i.quantity} × ${i.name}`).join(', '),
            hadNotPrinted: r.hadNotPrinted,
            source: r.source,
            reason: r.reason,
            tabletName: r.tabletName,
            byName: r.byName,
            orderMissing: order === null,
          };
        });
        const { start, end } = windowOf(from, to);
        const keep = inRange(locs, from, to);
        const sent = await tx
          .select({ locationId: kitchenTickets.locationId, sentAt: kitchenTickets.sentAt })
          .from(kitchenTickets)
          .where(
            and(
              inArray(kitchenTickets.locationId, ids),
              between(kitchenTickets.sentAt, start, end),
            ),
          );
        // Only a Relay prints for the kitchen, and only one new enough says so.
        const relays = await tx
          .select({ locationId: devices.locationId, version: relayStreams.softwareVersion })
          .from(devices)
          .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
          .where(
            and(
              inArray(devices.locationId, ids),
              eq(devices.kind, 'relay'),
              isNull(devices.revokedAt),
            ),
          );
        const venues = locs.filter((l) => l.kind === 'venue');
        const relayAt = (id: string) => relays.find((r) => r.locationId === id);
        return {
          ...header(req.params.businessId, locs, from, to),
          tickets: sent.filter((t) => keep(t.locationId, t.sentAt)).length,
          ...reprintsSummary(rows),
          rows,
          noRelay: venues.filter((l) => !relayAt(l.id)).map((l) => l.name),
          oldRelay: venues
            .filter((l) => {
              const relay = relayAt(l.id);
              return (
                relay &&
                (!relay.version || compareVersions(relay.version, REPRINTS_RELAY_VERSION) < 0)
              );
            })
            .map((l) => l.name),
        };
      }),
  );
};
