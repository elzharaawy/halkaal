import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  inventoryReportQuerySchema,
  inventoryReportSchema,
  latestStockReconciliationSchema,
  stockReconciliationSchema,
  tradingDay,
  uuidSchema,
  WASTE_REASONS,
  type InventoryReport,
  type InventoryReportItem,
  type StockBaseUnit,
  type StockCategory,
  type StockMovementKind,
  type StockReconciliation,
  type WasteReason,
} from '@tably/domain';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { readCosting } from '../stock/costing';
import { loadCosts } from '../stock/recipes';
import { latestReconciliation, recordReconciliation } from '../stock/reconcile-job';

const { locations, memberships, stockCounts, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });
const DAY_MS = 24 * 60 * 60 * 1000;

/** Which column of the report a movement kind adds to (opening movements make the opening figure). */
type Bucket = 'received' | 'transfer' | 'sold' | 'waste' | 'count' | 'opening';
const BUCKET: Record<StockMovementKind, Bucket | null> = {
  opening: 'opening',
  receipt: 'received',
  supplier_credit: 'received',
  transfer_in: 'transfer',
  transfer_out: 'transfer',
  sale: 'sold',
  correction: 'sold',
  return: 'sold',
  waste: 'waste',
  count_gain: 'count',
  count_loss: 'count',
  // between two places of the venue: they cancel out, and no column shows them
  place_out: null,
  place_in: null,
  // cost the method books apart from sales: part of what left, in no column
  to_kitchen: null,
  audit_cost: null,
  method_change: null,
};

/** Inventory reports (design `inventory-reports`) and the stock reconciliation behind the HQ notice (slice 8). */
export const stockReportRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('inventory:view');
  const manage = app.requirePermission('inventory:manage');

  async function locationOf(tx: Tx, c: Parameters<typeof assertLocationAccess>[0], id: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, id));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(c, loc);
    return loc;
  }

  app.get(
    '/locations/:locationId/inventory-report',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Stock value, usage, theoretical vs actual, waste and price changes over a range',
        security: bearer,
        params: locationParam,
        querystring: inventoryReportQuerySchema,
        response: { 200: inventoryReportSchema, ...errors },
      },
    },
    async (req): Promise<InventoryReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await locationOf(tx, req.user, req.params.locationId);
        const now = new Date();
        const [lastCount] = await tx
          .select({ postedAt: stockCounts.postedAt })
          .from(stockCounts)
          .where(
            and(
              eq(stockCounts.locationId, loc.id),
              eq(stockCounts.status, 'posted'),
              // a daily closing is every evening: "since the last count" would always be one day
              isNull(stockCounts.closingDay),
            ),
          )
          .orderBy(desc(stockCounts.postedAt))
          .limit(1);
        const lastCountAt = lastCount?.postedAt ?? null;
        const range = req.query.range;
        // "Since last count" starts just after the count's own movements; without a count it is the last 30 days.
        const from =
          range === 'count' && lastCountAt
            ? lastCountAt
            : new Date(now.getTime() - (range === '7d' ? 7 : 30) * DAY_MS);
        const fromIso = from.toISOString();
        const fromDay = tradingDay(from, loc.timezone, loc.dayRolloverHour);
        const toDay = tradingDay(now, loc.timezone, loc.dayRolloverHour);

        const [firstCount] = await tx
          .select({ id: stockCounts.id })
          .from(stockCounts)
          .where(
            and(
              eq(stockCounts.locationId, loc.id),
              eq(stockCounts.kind, 'first'),
              eq(stockCounts.status, 'posted'),
            ),
          );

        // Every item with stock or a movement here (and, once stock is counted, those with a reorder level that never
        // had any: they are at zero), with what moved in the range per kind.
        const rows = await tx.execute<{
          id: string;
          name: string;
          category: StockCategory;
          base_unit: StockBaseUnit;
          own_id: string | null;
          own_name: string | null;
          own_active: boolean | null;
          is_active: boolean;
          area: string | null;
          par_milli: string | null;
          on_hand: string | null;
          value: string | null;
          kind: StockMovementKind | null;
          qty: string | null;
          val: string | null;
          apart: string | null;
          valued: string | null;
        }>(sql`
          select i.id, i.name, i.category, i.base_unit, i.area, i.par_milli, i.is_active,
                 c.id as own_id, c.name as own_name, c.is_active as own_active,
                 l.qty_milli as on_hand, l.value_minor as value, m.kind, m.qty, m.val, m.apart,
                 coalesce(l.valued_milli, l.qty_milli) as valued
          from stock_items i
          left join stock_categories c on c.id = i.category_id
          left join stock_levels l on l.stock_item_id = i.id and l.location_id = ${loc.id}
          left join (
            select stock_item_id, kind, sum(qty_milli) as qty, sum(value_minor) as val,
              sum(qty_milli - coalesce(valued_milli, qty_milli)) as apart
            from stock_movements
            where location_id = ${loc.id} and occurred_at > ${fromIso}
            group by 1, 2
          ) m on m.stock_item_id = i.id
          where i.business_id = ${loc.businessId} and (l.stock_item_id is not null or m.kind is not null
            or (${!!firstCount} and i.is_active and i.par_milli > 0))
          order by i.name, i.id`);
        const { method } = await readCosting(tx, loc.businessId);
        const costs = await loadCosts(tx, loc.businessId, loc.id);
        /** What moved without a value (Simple and Audit book it another way), at the average cost. */
        const atCost = (r: { id: string; apart: string | null }) => {
          const cost = Number(r.apart ?? 0) === 0 ? null : costs(r.id);
          return cost ? Math.round((Number(r.apart) * cost.valueMinor) / cost.qtyMilli) : 0;
        };
        /** The value everything but the opening moved, as booked. */
        const booked = new Map<string, number>();
        const byId = new Map<string, InventoryReportItem>();
        for (const r of rows.rows) {
          let item = byId.get(r.id);
          if (!item) {
            item = {
              stockItemId: r.id,
              name: r.name,
              category: r.category,
              ownCategory: r.own_id
                ? { id: r.own_id, name: r.own_name!, isActive: r.own_active! }
                : null,
              isActive: r.is_active,
              baseUnit: r.base_unit,
              area: r.area,
              parMilli: r.par_milli === null ? null : Number(r.par_milli),
              openingMilli: 0,
              openingValueMinor: 0,
              receivedMilli: 0,
              receivedValueMinor: 0,
              transferMilli: 0,
              transferValueMinor: 0,
              soldMilli: 0,
              soldValueMinor: 0,
              wasteMilli: 0,
              wasteValueMinor: 0,
              countMilli: 0,
              countValueMinor: 0,
              onHandMilli: Number(r.on_hand ?? 0),
              valueMinor: Number(r.value ?? 0),
            };
            byId.set(r.id, item);
          }
          if (!r.kind) continue;
          const q = Number(r.qty ?? 0);
          const v = Number(r.val ?? 0);
          // A first count that found less than was delivered: what is missing was used, like any count difference.
          const bucket = r.kind === 'opening' && (q < 0 || v < 0) ? 'count' : BUCKET[r.kind];
          if (bucket !== 'opening') booked.set(r.id, (booked.get(r.id) ?? 0) + v);
          const used = v + atCost(r);
          switch (bucket) {
            case 'received':
              item.receivedMilli += q;
              item.receivedValueMinor += v;
              break;
            case 'transfer':
              item.transferMilli += q;
              item.transferValueMinor += v;
              break;
            case 'sold':
              item.soldMilli -= q;
              item.soldValueMinor -= used;
              break;
            case 'waste':
              item.wasteMilli -= q;
              item.wasteValueMinor -= used;
              break;
            case 'count':
              item.countMilli -= q;
              item.countValueMinor -= used;
              break;
            case 'opening':
              break; // part of the opening figure below
          }
        }
        const items = [...byId.values()];
        let theoreticalMinor = 0;
        let actualMinor = 0;
        for (const i of items) {
          // opening = closing - in + out, so that opening + received + transfers - used = closing exactly
          i.openingMilli =
            i.onHandMilli -
            i.receivedMilli -
            i.transferMilli +
            i.soldMilli +
            i.wasteMilli +
            i.countMilli;
          i.openingValueMinor = i.valueMinor - (booked.get(i.stockItemId) ?? 0);
          theoreticalMinor += i.soldValueMinor;
          actualMinor += i.soldValueMinor + i.wasteValueMinor + i.countValueMinor;
        }

        const sales = await tx.execute<{ net: string | null }>(sql`
          select sum(jl.credit_minor - jl.debit_minor) as net
          from journal_entries je
          join journal_lines jl on jl.entry_id = je.id
          join accounts a on a.id = jl.account_id
          where je.location_id = ${loc.id} and a.type = 'revenue'
            -- Invoices take no stock: without them the share of sales stays that of what the kitchen made.
            and coalesce(je.source_type, '') not in ('invoice', 'credit_note')
            and je.entry_date between ${fromDay} and ${toDay}`);

        const noRecipe = await tx.execute<{ n: string }>(sql`
          select count(distinct coalesce(menu_item_id::text, name)) as n
          from stock_deduction_issues
          where location_id = ${loc.id} and kind = 'no_recipe' and occurred_at > ${fromIso}`);

        const waste = await tx.execute<{ reason: WasteReason; n: string; val: string }>(sql`
          select reason, count(*) as n, sum(value_minor) as val
          from stock_waste
          where location_id = ${loc.id} and occurred_at > ${fromIso}
          group by reason`);
        const wasteOf = new Map(waste.rows.map((w) => [w.reason, w]));

        // Each delivery price against the one before it for the same supplier, item and unit.
        const prices = await tx.execute<{
          received_at: Date | string;
          supplier_name: string;
          stock_item_id: string;
          item_name: string;
          unit_name: string;
          price: string;
          prev: string;
        }>(sql`
          select * from (
            select gr.received_at, s.name as supplier_name, grl.stock_item_id, i.name as item_name, u.name as unit_name,
                   grl.unit_price_minor as price,
                   lag(grl.unit_price_minor) over (
                     partition by gr.supplier_id, grl.stock_item_id, grl.unit_id
                     order by gr.received_at, grl.id) as prev
            from goods_receipt_lines grl
            join goods_receipts gr on gr.id = grl.receipt_id
            join suppliers s on s.id = gr.supplier_id
            join stock_item_units u on u.id = grl.unit_id
            join stock_items i on i.id = grl.stock_item_id
            where gr.location_id = ${loc.id}
          ) x
          where x.received_at > ${fromIso} and x.prev is not null and x.prev <> x.price
          order by x.received_at desc, x.stock_item_id`);

        return {
          method,
          range,
          from: fromIso,
          to: now.toISOString(),
          timezone: loc.timezone,
          fromDay,
          toDay,
          lastCountAt: lastCountAt?.toISOString() ?? null,
          salesNetMinor: Number(sales.rows[0]?.net ?? 0),
          theoreticalMinor,
          actualMinor,
          soldWithoutRecipe: Number(noRecipe.rows[0]?.n ?? 0),
          items,
          waste: WASTE_REASONS.filter((r) => wasteOf.has(r))
            .map((reason) => ({
              reason,
              entries: Number(wasteOf.get(reason)!.n),
              valueMinor: Number(wasteOf.get(reason)!.val),
            }))
            .sort((a, b) => b.valueMinor - a.valueMinor),
          priceChanges: prices.rows.map((p) => {
            const price = Number(p.price);
            const prev = Number(p.prev);
            return {
              receivedAt: new Date(p.received_at).toISOString(),
              supplierName: p.supplier_name,
              stockItemId: p.stock_item_id,
              itemName: p.item_name,
              unitName: p.unit_name,
              previousMinor: prev,
              priceMinor: price,
              changePpm: Math.round(((price - prev) * 1_000_000) / prev),
            };
          }),
        };
      }),
  );

  // ─── reconciliation (the HQ notice) ─────────────────────────────────────────

  app.get(
    '/locations/:locationId/stock-reconciliation',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          "The latest check of the location's business: stock levels against movements and the books",
        security: bearer,
        params: locationParam,
        response: { 200: latestStockReconciliationSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await locationOf(tx, req.user, req.params.locationId);
        return { reconciliation: await latestReconciliation(tx, loc.businessId) };
      }),
  );

  app.post(
    '/locations/:locationId/stock-reconciliations',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: "Check the location's business now (the hourly job does the same)",
        security: bearer,
        params: locationParam,
        response: { 201: stockReconciliationSchema, ...errors },
      },
    },
    async (req, reply): Promise<StockReconciliation> => {
      const result = await withTenant(db, req.user.org, async (tx) => {
        const loc = await locationOf(tx, req.user, req.params.locationId);
        const [me] = await tx
          .select({ name: users.displayName })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.id, req.user.mid));
        return recordReconciliation(tx, loc.orgId, loc.businessId, me?.name ?? 'Staff');
      });
      reply.code(201);
      return result;
    },
  );
};
