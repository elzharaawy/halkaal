import { schema } from '@tably/db/pg';
import {
  courseName,
  errorResponseSchema,
  journalRef,
  journalSourceLabel,
  menuSubtotal,
  orderDetailsSchema,
  orderStaff,
  orderTimeline,
  uuidSchema,
  type OrderDetails,
  type OrderStory,
  type Permission,
} from '@tably/domain';
import { discountRows } from '@tably/pos-core';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation } from '../authz';
import { withTenant, type Db } from '../db';
import { forbidden, notFound } from '../errors';
import { loadOrders } from './orders';

const {
  approvalAlerts,
  orderMoves,
  businesses,
  journalEntries,
  journalLines,
  kitchenStations,
  kitchenTickets,
  locations,
  onlineOrders,
  orderLines,
  orders,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

/**
 * One bill for HQ's order panel. Anyone who works with orders or reads reports may open one of their own locations'; each
 * part beyond the items needs its own permission and is null without it (`orderDetailsSchema`).
 */
export const orderDetailRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/orders/:id/details',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['orders'],
        summary: 'A bill for HQ: items, free items, payments, refunds, staff and a timeline',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: { 200: orderDetailsSchema, ...errors },
      },
    },
    async (req): Promise<OrderDetails> => {
      const may = (p: Permission) => req.user.perms.includes(p);
      if (!may('pos:use') && !may('reports:read'))
        throw forbidden('Your role does not include orders', 'MISSING_PERMISSION');
      return withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx.select().from(orders).where(eq(orders.id, req.params.id));
        if (!row) throw notFound('Order not found');
        if (!canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
          throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
        const order = (await loadOrders(tx, [row]))[0]!;
        const [place] = await tx
          .select({
            name: locations.name,
            timezone: locations.timezone,
            courseNames: businesses.courseNames,
          })
          .from(locations)
          .innerJoin(businesses, eq(businesses.id, locations.businessId))
          .where(eq(locations.id, row.locationId));
        const stationName = new Map(
          (
            await tx
              .select({ id: kitchenStations.id, name: kitchenStations.name })
              .from(kitchenStations)
              .where(eq(kitchenStations.businessId, row.businessId))
          ).map((s) => [s.id, s.name]),
        );
        const tickets = await tx
          .select()
          .from(kitchenTickets)
          .where(eq(kitchenTickets.orderId, row.id))
          .orderBy(asc(kitchenTickets.sentAt), asc(kitchenTickets.id));
        const voidedAt = new Map(
          (
            await tx
              .select({ id: orderLines.id, at: orderLines.voidedAt })
              .from(orderLines)
              .where(eq(orderLines.orderId, row.id))
          ).map((l) => [l.id, l.at]),
        );
        const moves = await tx
          .select()
          .from(orderMoves)
          .where(or(eq(orderMoves.orderId, row.id), eq(orderMoves.toOrderId, row.id)))
          .orderBy(asc(orderMoves.happenedAt), asc(orderMoves.createdAt));
        const [online] = await tx
          .select()
          .from(onlineOrders)
          .where(or(eq(onlineOrders.orderId, row.id), eq(onlineOrders.relayOrderId, row.id)));
        const refused = may('orders:void')
          ? await tx
              .select()
              .from(approvalAlerts)
              .where(
                and(
                  eq(approvalAlerts.orderId, row.id),
                  eq(approvalAlerts.locationId, row.locationId),
                ),
              )
              .orderBy(asc(approvalAlerts.occurredAt))
          : [];

        const payments = order.payments.filter((p) => p.kind === 'payment');
        const refunds = order.payments.filter((p) => p.kind === 'refund');
        const money =
          may('payments:take') || may('reports:read')
            ? {
                payments,
                refunds,
                paidMinor: order.paidMinor,
                tipsMinor: order.tipsMinor,
                refundedMinor: order.refundedMinor + order.refundedTipsMinor,
                balanceMinor: order.status === 'void' ? 0 : order.balanceMinor,
              }
            : null;
        const lines: OrderStory['lines'] = order.lines.map((l) => ({
          id: l.id,
          name: l.name,
          quantity: l.quantity,
          modifiers: l.modifiers.map((m) => m.name),
          seat: l.seat,
          course: courseName(place!.courseNames, l.course),
          station: (l.stationId && stationName.get(l.stationId)) || null,
          note: l.note,
          status: l.status,
          unitPriceMinor: l.unitPriceMinor,
          netMinor: l.status === 'void' ? 0 : l.netMinor,
          refundedQuantity: l.refundedQuantity,
          comps: (l.comps ?? []).map((c) => ({ ...c })),
          discount: l.discount ?? null,
          discountMinor: l.discountMinor ?? 0,
          void:
            l.status === 'void'
              ? {
                  reason: l.voidReason ?? null,
                  byName: l.voidedByName ?? null,
                  approvedByName: l.voidApprovedByName ?? null,
                  askedByName: l.voidAskedByName ?? null,
                }
              : null,
          ticketId: l.ticketId ?? null,
          sentAt: l.sentAt ?? null,
          voidedAt: voidedAt.get(l.id)?.toISOString() ?? null,
        }));
        const story: OrderStory = {
          status: order.status,
          openedAt: order.openedAt,
          openedByName: order.openedByName,
          closedAt: order.closedAt,
          lines,
          discount: order.discount ?? null,
          brought: order.lines
            .filter((l) => l.status !== 'void')
            .flatMap((l) =>
              (l.carried?.shares ?? []).map((s) => ({
                given: s.given,
                item: s.on === 'item' ? l.name : null,
              })),
            ),
          mergedInto: order.mergedInto ?? null,
          moves: moves.map((m) => ({
            kind: m.kind,
            at: m.happenedAt.toISOString(),
            here: m.orderId === row.id,
            orderNumber: m.orderNumber,
            toOrderNumber: m.toOrderNumber,
            fromTableName: m.fromTableName,
            toTableName: m.toTableName,
            fromName: m.fromName,
            toName: m.toName,
            items: m.items,
            byName: m.byName,
            approvedByName: m.approvedByName,
          })),
          tickets: tickets.map((t) => ({
            id: t.id,
            station: (t.stationId && stationName.get(t.stationId)) || null,
            sentAt: t.sentAt.toISOString(),
            doneAt: t.doneAt?.toISOString() ?? null,
          })),
          money,
          online: online
            ? {
                placedAt: online.createdAt.toISOString(),
                acceptedAt: online.decidedAt?.toISOString() ?? null,
                acceptedByName: online.decidedByName,
              }
            : null,
          refused: refused.map((a) => ({
            at: a.occurredAt.toISOString(),
            what: a.what,
            staffName: a.staffName,
            managerName: a.managerName,
          })),
        };

        // What the bill, its stock and its refunds posted, by their source (an id each, so the unique index finds them).
        const ids = [row.id, ...refunds.map((r) => r.id)];
        const journal = may('finance:view')
          ? await tx
              .select({
                id: journalEntries.id,
                entryNo: journalEntries.entryNo,
                sourceType: journalEntries.sourceType,
                entryDate: journalEntries.entryDate,
                amountMinor: sql<string>`sum(${journalLines.debitMinor})`,
              })
              .from(journalEntries)
              .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
              .where(
                and(
                  eq(journalEntries.businessId, row.businessId),
                  inArray(journalEntries.sourceType, ['order', 'refund', 'stock_sale']),
                  inArray(journalEntries.sourceId, ids),
                ),
              )
              .groupBy(journalEntries.id)
              .orderBy(asc(journalEntries.postedAt), asc(journalEntries.id))
          : null;

        return {
          id: order.id,
          orderNumber: order.orderNumber,
          locationName: place!.name,
          timezone: place!.timezone,
          tradingDay: order.tradingDay,
          type: order.type,
          tableName: order.tableName,
          covers: order.covers,
          status: order.status,
          // An online order's note can carry the guest's name.
          note: online && !may('pos:use') ? null : order.note,
          openedByName: order.openedByName,
          serverName: order.serverName ?? null,
          mergedInto: order.mergedInto ?? null,
          openedAt: order.openedAt,
          closedAt: order.closedAt,
          lines: lines.map(({ ticketId: _t, sentAt: _s, voidedAt: _v, note, ...l }) => ({
            ...l,
            note: online && !may('pos:use') ? null : note,
          })),
          subtotalMinor: menuSubtotal(order),
          discounts: discountRows(order).map((d) => ({
            label: d.label,
            item: d.line?.name ?? null,
            amountMinor: d.amountMinor,
          })),
          taxMinor: order.taxMinor,
          totalMinor: order.totalMinor,
          freeMinor: lines.reduce(
            (n, l) => n + l.comps.reduce((q, c) => q + c.quantity, 0) * l.unitPriceMinor,
            0,
          ),
          money,
          staff: orderStaff(story),
          timeline: orderTimeline(story),
          guest:
            online && may('pos:use')
              ? {
                  name: online.guestName,
                  phone: online.guestPhone || null,
                  pickupAt: online.pickupAt.toISOString(),
                }
              : null,
          journal: journal
            ? journal.map((j) => ({
                id: j.id,
                ref: j.entryNo === null ? null : journalRef(j.entryNo),
                label: journalSourceLabel(j.sourceType),
                entryDate: j.entryDate,
                amountMinor: Number(j.amountMinor),
              }))
            : null,
        };
      });
    },
  );
};
