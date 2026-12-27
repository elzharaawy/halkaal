import { schema } from '@tably/db/pg';
import {
  billAccountsSchema,
  errorResponseSchema,
  expenseBillInputSchema,
  formatMinor,
  COST_OF_SALES_ACCOUNT,
  INVENTORY_ACCOUNT,
  isDrawerExpenseAccount,
  isPriceJump,
  journalRef,
  lineTotalMinor,
  payBillInputSchema,
  priceChangePpm,
  purchaseOrderInputSchema,
  purchaseOrderSchema,
  purchaseOrdersSchema,
  purchaseToBaseMilli,
  receiveGoodsInputSchema,
  receiveGoodsResultSchema,
  spreadExtra,
  supplierBalancesSchema,
  supplierBillDetailSchema,
  supplierBillSchema,
  supplierCreditInputSchema,
  supplierBillsSchema,
  tradingDay,
  uuidSchema,
  workOutBillLine,
  type BillLineInput,
  type CurrencyCode,
  type GoodsReceiptSummary,
  type PriceJump,
  type PurchaseOrder,
  type PurchaseOrderInput,
  type PurchaseOrderLine,
  type PurchaseOrderStatus,
  type PurchaseOrderSummary,
  type ReceiveGoodsInput,
  type StockCategory,
  type SupplierBill,
  type SupplierBillLine,
} from '@tably/domain';
import {
  goodsReceiptEntry,
  stockSaleEntry,
  supplierBillEntry,
  supplierCreditEntry,
  supplierPaymentEntry,
  type StockOutAmount,
} from '@tably/ledger';
import { issue, receive, settleShortfall, StockError } from '@tably/stock';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { namedAccount, suppliersAgainstBooks } from '../finance/payables';
import { payFromDrawer } from '../drawer';
import { assertVenue } from '../head-office';
import { AppError, forbidden, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
import { lockLevel, recordStep } from '../stock/levels';
import { assertHeld, chosenPlace } from '../stock/places';

const {
  businesses,
  locations,
  memberships,
  users,
  accounts,
  stockItems,
  stockItemUnits,
  suppliers,
  supplierItems,
  purchaseOrders,
  purchaseOrderLines,
  goodsReceipts,
  goodsReceiptLines,
  supplierBills,
  supplierBillLines,
  supplierPayments,
  supplierCredits,
  journalEntries,
  journalLines,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });
const businessParam = z.object({ businessId: uuidSchema });
const idParam = z.object({ id: uuidSchema });

type OrderRow = typeof purchaseOrders.$inferSelect;

const po = (n: number) => `PO-${String(n).padStart(4, '0')}`;

/** `date` plus whole days, as YYYY-MM-DD (calendar arithmetic, no time zones). */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const purchasingRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const manage = app.requirePermission('inventory:manage');
  const receivePerm = app.requirePermission('inventory:receive');
  /** Reading is for anyone who may view stock or receive goods. */
  const viewOrReceive = async (req: FastifyRequest) => {
    await app.requireUser(req);
    const p = req.user.perms;
    if (!p.includes('inventory:view') && !p.includes('inventory:receive'))
      throw forbidden('Missing permission inventory:view', 'MISSING_PERMISSION');
  };
  const view = app.requirePermission('inventory:view');

  async function whoAmI(tx: Tx, membershipId: string) {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  async function placeOf(tx: Tx, req: FastifyRequest, locationId: string) {
    const [place] = await tx
      .select({ location: locations, currency: businesses.currency })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, locationId));
    if (!place) throw notFound('Location not found');
    assertLocationAccess(req.user, place.location);
    return {
      location: place.location,
      currency: place.currency as CurrencyCode,
      today: (at = new Date()) =>
        tradingDay(at, place.location.timezone, place.location.dayRolloverHour),
    };
  }

  async function orderRow(tx: Tx, req: FastifyRequest, id: string, lock = false) {
    const q = tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Purchase order not found');
    assertLocationAccess(req.user, { id: row.locationId, businessId: row.businessId });
    return row;
  }

  // ─── purchase orders: loading ──────────────────────────────────────────────

  async function linesOf(tx: Tx, orderIds: string[]) {
    if (orderIds.length === 0) return [];
    return tx
      .select({
        line: purchaseOrderLines,
        itemName: stockItems.name,
        unitName: stockItemUnits.name,
        unitFactorMilli: stockItemUnits.factorMilli,
      })
      .from(purchaseOrderLines)
      .innerJoin(stockItems, eq(stockItems.id, purchaseOrderLines.stockItemId))
      .innerJoin(stockItemUnits, eq(stockItemUnits.id, purchaseOrderLines.unitId))
      .where(inArray(purchaseOrderLines.orderId, orderIds))
      .orderBy(asc(purchaseOrderLines.position));
  }

  async function summaries(tx: Tx, rows: OrderRow[]): Promise<PurchaseOrderSummary[]> {
    const ids = rows.map((r) => r.id);
    const lines = await linesOf(tx, ids);
    const supplierIds = [...new Set(rows.map((r) => r.supplierId))];
    const sup =
      supplierIds.length === 0
        ? []
        : await tx.select().from(suppliers).where(inArray(suppliers.id, supplierIds));
    const supplierOf = new Map(sup.map((s) => [s.id, s]));
    return rows.map((r) => {
      const mine = lines.filter((l) => l.line.orderId === r.id);
      const goods = mine.reduce(
        (s, l) => s + lineTotalMinor(l.line.unitPriceMinor, l.line.orderedMilli),
        0,
      );
      const s = supplierOf.get(r.supplierId);
      return {
        id: r.id,
        locationId: r.locationId,
        number: r.number,
        supplierId: r.supplierId,
        supplierName: s?.name ?? '',
        paymentTermsDays: s?.paymentTermsDays ?? 0,
        status: r.status as PurchaseOrderStatus,
        expectedDate: r.expectedDate,
        notes: r.notes,
        goodsMinor: goods,
        extraMinor: r.extraMinor,
        totalMinor: goods + r.extraMinor,
        lineCount: mine.length,
        createdByName: r.createdByName,
        createdAt: r.createdAt.toISOString(),
        sentAt: r.sentAt?.toISOString() ?? null,
        sentByName: r.sentByName,
      };
    });
  }

  async function toOrder(tx: Tx, row: OrderRow): Promise<PurchaseOrder> {
    const [summary] = await summaries(tx, [row]);
    const lines = await linesOf(tx, [row.id]);
    const received = await tx
      .select({
        lineId: goodsReceiptLines.orderLineId,
        total: sql<string>`coalesce(sum(${goodsReceiptLines.receivedMilli}), 0)`,
      })
      .from(goodsReceiptLines)
      .where(
        inArray(
          goodsReceiptLines.orderLineId,
          lines.map((l) => l.line.id),
        ),
      )
      .groupBy(goodsReceiptLines.orderLineId);
    const receivedOf = new Map(received.map((r) => [r.lineId, Number(r.total)]));
    const last = await tx
      .select()
      .from(supplierItems)
      .where(eq(supplierItems.supplierId, row.supplierId));
    const lastOf = (itemId: string, unitId: string) =>
      last.find((s) => s.stockItemId === itemId && s.unitId === unitId)?.lastPriceMinor ?? null;
    const receipts = await tx
      .select({ receipt: goodsReceipts, billId: supplierBills.id })
      .from(goodsReceipts)
      .leftJoin(supplierBills, eq(supplierBills.receiptId, goodsReceipts.id))
      .where(eq(goodsReceipts.orderId, row.id))
      .orderBy(asc(goodsReceipts.receivedAt));
    return {
      ...summary!,
      lines: lines.map((l): PurchaseOrderLine => ({
        id: l.line.id,
        stockItemId: l.line.stockItemId,
        itemName: l.itemName,
        unitId: l.line.unitId,
        unitName: l.unitName,
        orderedMilli: l.line.orderedMilli,
        unitPriceMinor: l.line.unitPriceMinor,
        lineTotalMinor: lineTotalMinor(l.line.unitPriceMinor, l.line.orderedMilli),
        receivedMilli: receivedOf.get(l.line.id) ?? 0,
        lastPriceMinor: lastOf(l.line.stockItemId, l.line.unitId),
      })),
      receipts: receipts.map((r): GoodsReceiptSummary => ({
        id: r.receipt.id,
        receivedAt: r.receipt.receivedAt.toISOString(),
        entryDate: r.receipt.entryDate,
        byName: r.receipt.byName,
        goodsMinor: r.receipt.goodsMinor,
        extraMinor: r.receipt.extraMinor,
        totalMinor: r.receipt.totalMinor,
        invoiceNumber: r.receipt.invoiceNumber,
        billId: r.billId,
      })),
    };
  }

  /** Check the supplier and every line against the business, and settle the prices. */
  async function resolveLines(
    tx: Tx,
    businessId: string,
    input: PurchaseOrderInput,
  ): Promise<
    { stockItemId: string; unitId: string; orderedMilli: number; unitPriceMinor: number }[]
  > {
    const [supplier] = await tx
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.businessId, businessId)));
    if (!supplier)
      throw new AppError(400, 'INVALID_REFERENCE', 'Unknown supplier for this business');
    if (!supplier.isActive)
      throw new AppError(400, 'SUPPLIER_ARCHIVED', 'This supplier is archived');
    if (supplier.expenseOnly)
      throw conflict(
        'This supplier only sells things that are not stock: enter a bill instead',
        'EXPENSE_ONLY',
      );
    const itemIds = [...new Set(input.lines.map((l) => l.stockItemId))];
    const items = await tx
      .select({ id: stockItems.id, isActive: stockItems.isActive })
      .from(stockItems)
      .where(and(inArray(stockItems.id, itemIds), eq(stockItems.businessId, businessId)));
    if (items.length !== itemIds.length)
      throw new AppError(400, 'INVALID_REFERENCE', 'Unknown stock item for this business');
    if (items.some((i) => !i.isActive))
      throw new AppError(400, 'ITEM_ARCHIVED', 'An archived stock item cannot be ordered');
    const units = await tx
      .select({ id: stockItemUnits.id, itemId: stockItemUnits.stockItemId })
      .from(stockItemUnits)
      .where(inArray(stockItemUnits.stockItemId, itemIds));
    const prices = await tx
      .select()
      .from(supplierItems)
      .where(eq(supplierItems.supplierId, supplier.id));
    return input.lines.map((l) => {
      if (!units.some((u) => u.id === l.unitId && u.itemId === l.stockItemId))
        throw new AppError(
          400,
          'INVALID_REFERENCE',
          'That purchase unit does not belong to the item',
        );
      const price =
        l.unitPriceMinor ??
        prices.find((p) => p.stockItemId === l.stockItemId && p.unitId === l.unitId)
          ?.lastPriceMinor;
      if (price === undefined || price === null)
        throw new AppError(
          400,
          'MISSING_PRICE',
          'Enter a price: this supplier has no price for it yet',
        );
      return {
        stockItemId: l.stockItemId,
        unitId: l.unitId,
        orderedMilli: l.orderedMilli,
        unitPriceMinor: price,
      };
    });
  }

  async function writeLines(
    tx: Tx,
    row: OrderRow,
    lines: Awaited<ReturnType<typeof resolveLines>>,
  ) {
    await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, row.id));
    await tx.insert(purchaseOrderLines).values(
      lines.map((l, i) => ({
        orgId: row.orgId,
        orderId: row.id,
        position: i,
        ...l,
      })),
    );
  }

  // ─── purchase orders: routes ───────────────────────────────────────────────

  app.get(
    '/locations/:locationId/purchase-orders',
    {
      preHandler: viewOrReceive,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Purchase orders of a location, newest first',
        security: bearer,
        params: locationParam,
        response: { 200: purchaseOrdersSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        await placeOf(tx, req, req.params.locationId);
        const rows = await tx
          .select()
          .from(purchaseOrders)
          .where(eq(purchaseOrders.locationId, req.params.locationId))
          .orderBy(desc(purchaseOrders.number));
        return { orders: await summaries(tx, rows) };
      }),
  );

  app.post(
    '/locations/:locationId/purchase-orders',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Draft a purchase order',
        security: bearer,
        params: locationParam,
        body: purchaseOrderInputSchema,
        response: { 201: purchaseOrderSchema, ...errors },
      },
    },
    async (req, reply) => {
      const result = await withTenant(db, req.user.org, async (tx) => {
        const { location } = await placeOf(tx, req, req.params.locationId);
        await assertVenue(tx, location.id);
        const lines = await resolveLines(tx, location.businessId, req.body);
        // Numbers count up per location: the location row is the lock.
        await tx
          .select({ id: locations.id })
          .from(locations)
          .where(eq(locations.id, location.id))
          .for('update');
        const [last] = await tx
          .select({ next: sql<number>`coalesce(max(${purchaseOrders.number}), 0) + 1` })
          .from(purchaseOrders)
          .where(eq(purchaseOrders.locationId, location.id));
        const [row] = await tx
          .insert(purchaseOrders)
          .values({
            orgId: req.user.org,
            businessId: location.businessId,
            locationId: location.id,
            supplierId: req.body.supplierId,
            number: Number(last?.next ?? 1),
            status: 'draft',
            expectedDate: req.body.expectedDate ?? null,
            notes: req.body.notes || null,
            extraMinor: req.body.extraMinor,
            createdByName: await whoAmI(tx, req.user.mid),
          })
          .returning();
        await writeLines(tx, row!, lines);
        return toOrder(tx, row!);
      });
      return reply.code(201).send(result);
    },
  );

  app.get(
    '/purchase-orders/:id',
    {
      preHandler: viewOrReceive,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'A purchase order with its lines and receipts',
        security: bearer,
        params: idParam,
        response: { 200: purchaseOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        toOrder(tx, await orderRow(tx, req, req.params.id)),
      ),
  );

  app.put(
    '/purchase-orders/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Change a draft purchase order (supplier, date, notes, lines)',
        security: bearer,
        params: idParam,
        body: purchaseOrderInputSchema,
        response: { 200: purchaseOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await orderRow(tx, req, req.params.id, true);
        if (row.status !== 'draft') throw conflict('Only a draft can be changed', 'NOT_A_DRAFT');
        const lines = await resolveLines(tx, row.businessId, req.body);
        const [updated] = await tx
          .update(purchaseOrders)
          .set({
            supplierId: req.body.supplierId,
            expectedDate: req.body.expectedDate ?? null,
            notes: req.body.notes || null,
            extraMinor: req.body.extraMinor,
          })
          .where(eq(purchaseOrders.id, row.id))
          .returning();
        await writeLines(tx, updated!, lines);
        return toOrder(tx, updated!);
      }),
  );

  app.post(
    '/purchase-orders/:id/send',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Mark a draft as sent to the supplier (print it or copy its text from HQ)',
        security: bearer,
        params: idParam,
        response: { 200: purchaseOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await orderRow(tx, req, req.params.id, true);
        if (row.status !== 'draft') throw conflict('Only a draft can be sent', 'NOT_A_DRAFT');
        const [updated] = await tx
          .update(purchaseOrders)
          .set({ status: 'sent', sentAt: new Date(), sentByName: await whoAmI(tx, req.user.mid) })
          .where(eq(purchaseOrders.id, row.id))
          .returning();
        return toOrder(tx, updated!);
      }),
  );

  app.post(
    '/purchase-orders/:id/cancel',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Cancel an order nothing has arrived for',
        security: bearer,
        params: idParam,
        response: { 200: purchaseOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await orderRow(tx, req, req.params.id, true);
        if (row.status !== 'draft' && row.status !== 'sent')
          throw conflict(
            'Only a draft or sent order nothing arrived for can be cancelled',
            'NOT_CANCELLABLE',
          );
        const [updated] = await tx
          .update(purchaseOrders)
          .set({ status: 'cancelled', closedAt: new Date() })
          .where(eq(purchaseOrders.id, row.id))
          .returning();
        return toOrder(tx, updated!);
      }),
  );

  app.post(
    '/purchase-orders/:id/close',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Close a part-received order: the rest is not coming',
        security: bearer,
        params: idParam,
        response: { 200: purchaseOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await orderRow(tx, req, req.params.id, true);
        if (row.status !== 'part_received')
          throw conflict('Only a part-received order can be closed', 'NOT_PART_RECEIVED');
        const [updated] = await tx
          .update(purchaseOrders)
          .set({ status: 'received', closedAt: new Date() })
          .where(eq(purchaseOrders.id, row.id))
          .returning();
        return toOrder(tx, updated!);
      }),
  );

  // ─── receiving ─────────────────────────────────────────────────────────────

  /** What of the order has not arrived yet, line by line. */
  const shortOf = (order: PurchaseOrder) =>
    order.lines
      .map((l) => ({
        stockItemId: l.stockItemId,
        itemName: l.itemName,
        shortMilli: l.orderedMilli - l.receivedMilli,
      }))
      .filter((s) => s.shortMilli > 0);

  /**
   * The delivery a form was already used for, or null when the form is new; 409 when it holds something else now. Call
   * it with the order locked: the same form sent twice at once waits there for the first.
   */
  async function receivedBefore(
    tx: Tx,
    order: typeof purchaseOrders.$inferSelect,
    input: ReceiveGoodsInput,
  ) {
    if (!input.id) return null;
    const [before] = await tx.select().from(goodsReceipts).where(eq(goodsReceipts.id, input.id));
    if (!before) return null;
    const lines = await tx
      .select()
      .from(goodsReceiptLines)
      .where(eq(goodsReceiptLines.receiptId, before.id));
    const text = (l: { id: string; receivedMilli: number; unitPriceMinor: number }) =>
      `${l.id} ${l.receivedMilli} ${l.unitPriceMinor}`;
    const kept = lines.map((l) => text({ ...l, id: l.orderLineId })).sort();
    const sent = input.lines
      .filter((l) => l.receivedMilli > 0)
      .map((l) => text({ ...l, id: l.poLineId }))
      .sort();
    const same =
      before.orderId === order.id &&
      before.extraMinor === input.extraMinor &&
      before.invoiceNumber === (input.invoiceNumber || null) &&
      before.note === (input.note || null) &&
      kept.join() === sent.join() &&
      // asked to close the order now, and the first time not
      (!input.complete || order.status === 'received');
    if (!same)
      throw conflict(
        'This delivery was already received. Open the order again to receive another',
        'DELIVERY_EXISTS',
      );
    const now = await toOrder(tx, order);
    return {
      order: now,
      receipt: now.receipts.find((r) => r.id === before.id)!,
      // The price it was compared with is gone: this delivery's own price has taken its place.
      priceJumps: [],
      short: shortOf(now),
    };
  }

  app.post(
    '/purchase-orders/:id/receive',
    {
      preHandler: receivePerm,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary:
          'Receive goods against an order: stock goes up at its average cost, inventory and accounts payable are posted, a bill is made',
        security: bearer,
        params: idParam,
        body: receiveGoodsInputSchema,
        response: { 200: receiveGoodsResultSchema, 201: receiveGoodsResultSchema, ...errors },
      },
    },
    async (req, reply) => {
      const result = await withTenant(db, req.user.org, async (tx) => {
        const row = await orderRow(tx, req, req.params.id, true);
        // Before the status: a delivery sent again may be the one that closed the order.
        const before = await receivedBefore(tx, row, req.body);
        if (before) return { delivery: before, isNew: false };
        if (row.status !== 'sent' && row.status !== 'part_received')
          throw conflict(
            row.status === 'draft'
              ? 'Send the order before receiving against it'
              : 'This order is not waiting for goods',
            'NOT_RECEIVABLE',
          );
        const place = await placeOf(tx, req, row.locationId);
        const orderLines = await linesOf(tx, [row.id]);
        const byLine = new Map(orderLines.map((l) => [l.line.id, l]));
        const store = await chosenPlace(tx, row.locationId, req.body.placeId);
        const seen = new Set<string>();
        for (const l of req.body.lines) {
          if (!byLine.has(l.poLineId))
            throw new AppError(400, 'INVALID_REFERENCE', 'A line does not belong to this order');
          if (seen.has(l.poLineId))
            throw new AppError(400, 'DUPLICATE_LINE', 'A line appears twice');
          seen.add(l.poLineId);
        }
        const arriving = req.body.lines.filter((l) => l.receivedMilli > 0);
        if (arriving.length === 0)
          throw new AppError(400, 'NOTHING_RECEIVED', 'Nothing was received: enter what arrived');

        const [supplier] = await tx
          .select()
          .from(suppliers)
          .where(eq(suppliers.id, row.supplierId));
        if (!supplier) throw notFound('Supplier not found');
        const items = await tx
          .select()
          .from(stockItems)
          .where(
            inArray(
              stockItems.id,
              arriving.map((l) => byLine.get(l.poLineId)!.line.stockItemId),
            ),
          );
        const itemOf = new Map(items.map((i) => [i.id, i]));

        // Cost: goods in whole cents per line, tax and delivery spread over the lines.
        const goods = arriving.map((l) => lineTotalMinor(l.unitPriceMinor, l.receivedMilli));
        const shares = spreadExtra(goods, req.body.extraMinor);
        const goodsTotal = goods.reduce((s, v) => s + v, 0);
        const total = goodsTotal + req.body.extraMinor;

        const now = new Date();
        const entryDate = place.today(now);
        const who = await whoAmI(tx, req.user.mid);
        const [receipt] = await tx
          .insert(goodsReceipts)
          .values({
            id: req.body.id,
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            orderId: row.id,
            supplierId: row.supplierId,
            receivedAt: now,
            entryDate,
            goodsMinor: goodsTotal,
            extraMinor: req.body.extraMinor,
            totalMinor: total,
            invoiceNumber: req.body.invoiceNumber || null,
            note: req.body.note || null,
            byName: who,
          })
          .returning();

        const lineRows = arriving.map((l, i) => {
          const src = byLine.get(l.poLineId)!;
          return {
            orgId: row.orgId,
            receiptId: receipt!.id,
            orderLineId: l.poLineId,
            stockItemId: src.line.stockItemId,
            unitId: src.line.unitId,
            receivedMilli: l.receivedMilli,
            unitPriceMinor: l.unitPriceMinor,
            qtyMilli: purchaseToBaseMilli(l.receivedMilli, src.unitFactorMilli),
            goodsMinor: goods[i]!,
            valueMinor: goods[i]! + shares[i]!,
          };
        });
        await tx.insert(goodsReceiptLines).values(lineRows);

        // Price check against what this supplier charged last time.
        const known = await tx
          .select()
          .from(supplierItems)
          .where(eq(supplierItems.supplierId, row.supplierId));
        const priceJumps: PriceJump[] = [];
        for (const l of lineRows) {
          const previous =
            known.find((k) => k.stockItemId === l.stockItemId && k.unitId === l.unitId)
              ?.lastPriceMinor ?? byLine.get(l.orderLineId)!.line.unitPriceMinor;
          const change = priceChangePpm(previous, l.unitPriceMinor);
          if (change !== null && isPriceJump(change))
            priceJumps.push({
              stockItemId: l.stockItemId,
              itemName: itemOf.get(l.stockItemId)?.name ?? '',
              previousMinor: previous,
              priceMinor: l.unitPriceMinor,
              changePpm: change,
            });
        }

        // Stock: one movement per item (lines of the same item in two units add up).
        const perItem = new Map<string, { qty: number; value: number }>();
        for (const l of lineRows) {
          const cur = perItem.get(l.stockItemId) ?? { qty: 0, value: 0 };
          perItem.set(l.stockItemId, {
            qty: cur.qty + l.qtyMilli,
            value: cur.value + l.valueMinor,
          });
        }
        const perCategory = new Map<StockCategory, number>();
        // stock sold before it was there took no value: this delivery pays for it (cost of sales)
        const shortfall: StockOutAmount[] = [];
        const account = await ledger.accountsByCode(tx, row.businessId);
        try {
          for (const [stockItemId, v] of perItem) {
            const key = {
              orgId: row.orgId,
              businessId: row.businessId,
              locationId: row.locationId,
              stockItemId,
            };
            const level = await lockLevel(tx, key);
            const step = receive(level, { qtyMilli: v.qty, valueMinor: v.value });
            await recordStep(tx, { ...key, placeId: store.id }, step, {
              kind: 'receipt',
              occurredAt: now,
              sourceType: 'goods_receipt',
              sourceId: receipt!.id,
              note: `${po(row.number)} from ${supplier.name}`,
              byName: who,
            });
            const cat = itemOf.get(stockItemId)!.category as StockCategory;
            perCategory.set(cat, (perCategory.get(cat) ?? 0) + step.movement.valueMinor);
            const settle = settleShortfall(level, step.level, step.movement);
            if (settle) {
              await recordStep(tx, { ...key, placeId: store.id }, settle, {
                kind: 'sale',
                occurredAt: now,
                sourceType: 'sale_shortfall',
                sourceId: receipt!.id,
                note: `Sold before ${po(row.number)} arrived`,
                byName: who,
              });
              shortfall.push({
                expenseAccountId: account(COST_OF_SALES_ACCOUNT[cat]),
                inventoryAccountId: account(INVENTORY_ACCOUNT[cat]),
                valueMinor: -settle.movement.valueMinor,
              });
            }
          }
        } catch (err) {
          if (err instanceof StockError) throw new AppError(err.statusCode, err.code, err.message);
          throw err;
        }

        // Books: inventory up, accounts payable up, and a bill that falls due after the supplier's terms.
        const draft = goodsReceiptEntry({
          orgId: row.orgId,
          businessId: row.businessId,
          locationId: row.locationId,
          entryDate,
          currency: place.currency,
          receiptId: receipt!.id,
          supplierName: supplier.name,
          purchaseOrderNumber: row.number,
          amounts: [...perCategory].map(([category, valueMinor]) => ({
            accountId: account(INVENTORY_ACCOUNT[category]),
            valueMinor,
          })),
          payableAccountId: account('2300'),
        });
        if (draft) {
          await ledger.postInTx(tx, draft);
          await tx.insert(supplierBills).values({
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            supplierId: row.supplierId,
            kind: 'goods',
            receiptId: receipt!.id,
            invoiceNumber: req.body.invoiceNumber || null,
            description: `${po(row.number)} goods received`,
            billDate: entryDate,
            dueDate: addDays(entryDate, supplier.paymentTermsDays),
            totalMinor: total,
            createdByName: who,
          });
        }

        const settled = stockSaleEntry({
          orgId: row.orgId,
          businessId: row.businessId,
          locationId: row.locationId,
          entryDate,
          currency: place.currency,
          sourceType: 'stock_shortfall',
          sourceId: receipt!.id,
          label: po(row.number),
          amounts: shortfall,
        });
        if (settled) await ledger.postInTx(tx, settled);

        // What this supplier charges now becomes the price to compare with next time.
        for (const l of lineRows) {
          await tx
            .insert(supplierItems)
            .values({
              orgId: row.orgId,
              businessId: row.businessId,
              supplierId: row.supplierId,
              stockItemId: l.stockItemId,
              unitId: l.unitId,
              lastPriceMinor: l.unitPriceMinor,
            })
            .onConflictDoUpdate({
              target: [supplierItems.supplierId, supplierItems.stockItemId, supplierItems.unitId],
              set: { lastPriceMinor: l.unitPriceMinor, updatedAt: now },
            });
        }

        // Is the order complete? Everything ordered has arrived, or the receiver closed it short.
        const received = await tx
          .select({
            lineId: goodsReceiptLines.orderLineId,
            total: sql<string>`sum(${goodsReceiptLines.receivedMilli})`,
          })
          .from(goodsReceiptLines)
          .where(
            inArray(
              goodsReceiptLines.orderLineId,
              orderLines.map((l) => l.line.id),
            ),
          )
          .groupBy(goodsReceiptLines.orderLineId);
        const receivedOf = new Map(received.map((r) => [r.lineId, Number(r.total)]));
        const short = orderLines
          .map((l) => ({
            stockItemId: l.line.stockItemId,
            itemName: l.itemName,
            shortMilli: l.line.orderedMilli - (receivedOf.get(l.line.id) ?? 0),
          }))
          .filter((s) => s.shortMilli > 0);
        const done = short.length === 0 || req.body.complete;
        const [updated] = await tx
          .update(purchaseOrders)
          .set({
            status: done ? 'received' : 'part_received',
            closedAt: done ? now : null,
          })
          .where(eq(purchaseOrders.id, row.id))
          .returning();

        const order = await toOrder(tx, updated!);
        const delivery = {
          order,
          receipt: order.receipts.find((r) => r.id === receipt!.id)!,
          priceJumps,
          short,
        };
        return { delivery, isNew: true };
      });
      return reply.code(result.isNew ? 201 : 200).send(result.delivery);
    },
  );

  // ─── bills and payments ────────────────────────────────────────────────────

  type BillRow = typeof supplierBills.$inferSelect;
  /** What makes two lines the same when a form is sent twice. */
  type LineTyped = Omit<
    SupplierBillLine,
    | 'id'
    | 'stockItemId'
    | 'accountCode'
    | 'accountName'
    | 'unitName'
    | 'totalMinor'
    | 'creditedMinor'
  >;
  const accountCols = { id: accounts.id, code: accounts.code, name: accounts.name };

  /** The account a bill from before there were lines was entered against: the debit of its entry. */
  async function accountsOfOldBills(tx: Tx, billIds: string[]) {
    if (billIds.length === 0) return new Map<string, { id: string; code: string; name: string }>();
    const rows = await tx
      .select({ billId: journalEntries.sourceId, account: accountCols })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(
        and(
          eq(journalEntries.sourceType, 'supplier_bill'),
          inArray(journalEntries.sourceId, billIds),
          sql`${journalLines.debitMinor} > 0`,
        ),
      );
    return new Map(rows.map((r) => [r.billId!, r.account]));
  }

  /**
   * What each bill bought. A typed bill's own lines; for goods the lines of the delivery; for a bill from before there
   * were lines one, made of its description, account and total. Old records are only read, never filled in.
   */
  async function linesOfBills(
    tx: Tx,
    bills: BillRow[],
    credits: (typeof supplierCredits.$inferSelect)[],
  ): Promise<Map<string, SupplierBillLine[]>> {
    const out = new Map<string, SupplierBillLine[]>(bills.map((b) => [b.id, []]));
    const typed = bills.filter((b) => b.lineCount > 0);
    const old = bills.filter((b) => b.lineCount === 0 && !b.receiptId);
    const goods = new Map(bills.flatMap((b) => (b.receiptId ? [[b.receiptId, b]] : [])));
    const creditedOn = (billId: string, of: (c: (typeof credits)[number]) => boolean) =>
      credits.reduce((n, c) => (c.billId === billId && of(c) ? n + c.amountMinor : n), 0);

    if (typed.length) {
      const rows = await tx
        .select({ line: supplierBillLines, account: accountCols })
        .from(supplierBillLines)
        .innerJoin(accounts, eq(accounts.id, supplierBillLines.accountId))
        .where(
          inArray(
            supplierBillLines.billId,
            typed.map((b) => b.id),
          ),
        )
        .orderBy(asc(supplierBillLines.lineNo));
      for (const { line: l, account } of rows)
        out.get(l.billId)!.push({
          id: l.id,
          lineNo: l.lineNo,
          description: l.description,
          stockItemId: null,
          accountId: account.id,
          accountCode: account.code,
          accountName: account.name,
          qtyMilli: l.qtyMilli,
          unitName: null,
          unitPriceMinor: l.unitPriceMinor,
          discountPpm: l.discountPpm,
          discountMinor: l.discountMinor,
          taxRatePpm: l.taxRatePpm,
          taxMinor: l.taxMinor,
          totalMinor: l.totalMinor,
          creditedMinor: creditedOn(l.billId, (c) => c.billLineId === l.id),
        });
    }
    const oldAccounts = await accountsOfOldBills(
      tx,
      old.map((b) => b.id),
    );
    for (const b of old) {
      const account = oldAccounts.get(b.id);
      out.get(b.id)!.push({
        id: null,
        lineNo: 1,
        description: b.description ?? 'Bill',
        stockItemId: null,
        accountId: account?.id ?? null,
        accountCode: account?.code ?? '',
        accountName: account?.name ?? '',
        qtyMilli: 1_000,
        unitName: null,
        unitPriceMinor: b.totalMinor,
        discountPpm: null,
        discountMinor: 0,
        taxRatePpm: null,
        taxMinor: 0,
        totalMinor: b.totalMinor,
        creditedMinor: creditedOn(b.id, () => true),
      });
    }
    if (goods.size) {
      const rows = await tx
        .select({
          line: goodsReceiptLines,
          itemName: stockItems.name,
          category: stockItems.category,
          unitName: stockItemUnits.name,
        })
        .from(goodsReceiptLines)
        .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, goodsReceiptLines.orderLineId))
        .innerJoin(stockItems, eq(stockItems.id, goodsReceiptLines.stockItemId))
        .innerJoin(stockItemUnits, eq(stockItemUnits.id, goodsReceiptLines.unitId))
        .where(inArray(goodsReceiptLines.receiptId, [...goods.keys()]))
        .orderBy(asc(purchaseOrderLines.position));
      const inventory = await tx
        .select({ ...accountCols, businessId: accounts.businessId })
        .from(accounts)
        .where(inArray(accounts.code, Object.values(INVENTORY_ACCOUNT)));
      const seen = new Set<string>();
      for (const { line: l, ...item } of rows) {
        const bill = goods.get(l.receiptId)!;
        const lines = out.get(bill.id)!;
        const code = INVENTORY_ACCOUNT[item.category as StockCategory];
        const account = inventory.find((a) => a.businessId === bill.businessId && a.code === code);
        // A credit note on goods names the item, not the line: it shows on the item's first one.
        const key = `${bill.id} ${l.stockItemId}`;
        lines.push({
          id: null,
          lineNo: lines.length + 1,
          description: item.itemName,
          stockItemId: l.stockItemId,
          accountId: account?.id ?? null,
          accountCode: code,
          accountName: account?.name ?? '',
          qtyMilli: l.receivedMilli,
          unitName: item.unitName,
          unitPriceMinor: l.unitPriceMinor,
          discountPpm: null,
          discountMinor: 0,
          taxRatePpm: null,
          taxMinor: l.valueMinor - l.goodsMinor,
          totalMinor: l.valueMinor,
          creditedMinor: seen.has(key)
            ? 0
            : creditedOn(bill.id, (c) => c.stockItemId === l.stockItemId),
        });
        seen.add(key);
      }
    }
    return out;
  }

  async function loadBills(
    tx: Tx,
    where: ReturnType<typeof and>,
    today: (locationId: string) => string,
    /** What was bought is left out where only the sums count. */
    withLines = true,
  ): Promise<SupplierBill[]> {
    const bills = await tx
      .select({
        bill: supplierBills,
        supplierName: suppliers.name,
        poId: purchaseOrders.id,
        poNumber: purchaseOrders.number,
      })
      .from(supplierBills)
      .innerJoin(suppliers, eq(suppliers.id, supplierBills.supplierId))
      .leftJoin(goodsReceipts, eq(goodsReceipts.id, supplierBills.receiptId))
      .leftJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.orderId))
      .where(where)
      .orderBy(asc(supplierBills.dueDate), asc(supplierBills.createdAt));
    if (bills.length === 0) return [];
    const pays = await tx
      .select()
      .from(supplierPayments)
      .where(
        inArray(
          supplierPayments.billId,
          bills.map((b) => b.bill.id),
        ),
      )
      .orderBy(asc(supplierPayments.paidAt));
    const receiptIds = bills.flatMap((b) => (b.bill.receiptId ? [b.bill.receiptId] : []));
    const receiptItems = receiptIds.length
      ? await tx
          .selectDistinct({
            receiptId: goodsReceiptLines.receiptId,
            stockItemId: goodsReceiptLines.stockItemId,
          })
          .from(goodsReceiptLines)
          .where(inArray(goodsReceiptLines.receiptId, receiptIds))
      : [];
    const credits = await tx
      .select()
      .from(supplierCredits)
      .where(
        inArray(
          supplierCredits.billId,
          bills.map((b) => b.bill.id),
        ),
      )
      .orderBy(asc(supplierCredits.createdAt));
    const lines = withLines
      ? await linesOfBills(
          tx,
          bills.map((b) => b.bill),
          credits,
        )
      : null;
    return bills.map((b) => {
      const mine = pays.filter((p) => p.billId === b.bill.id);
      const paid = mine.reduce((s, p) => s + p.amountMinor, 0);
      const myCredits = credits.filter((c) => c.billId === b.bill.id);
      const credited = myCredits.reduce((s, c) => s + c.amountMinor, 0);
      const balance = b.bill.totalMinor - paid - credited;
      return {
        id: b.bill.id,
        locationId: b.bill.locationId,
        supplierId: b.bill.supplierId,
        supplierName: b.supplierName,
        kind: b.bill.kind as SupplierBill['kind'],
        purchaseOrderId: b.poId,
        purchaseOrderNumber: b.poNumber,
        invoiceNumber: b.bill.invoiceNumber,
        description: b.bill.description,
        billDate: b.bill.billDate,
        dueDate: b.bill.dueDate,
        totalMinor: b.bill.totalMinor,
        paidMinor: paid,
        balanceMinor: balance,
        status:
          balance === 0 ? 'paid' : b.bill.dueDate < today(b.bill.locationId) ? 'overdue' : 'open',
        payments: mine.map((p) => ({
          id: p.id,
          method: p.method as 'bank' | 'cash',
          amountMinor: p.amountMinor,
          reference: p.reference,
          paidAt: p.paidAt.toISOString(),
          entryDate: p.entryDate,
          byName: p.byName,
        })),
        creditedMinor: credited,
        createdByName: b.bill.createdByName,
        createdAt: b.bill.createdAt.toISOString(),
        lines: lines?.get(b.bill.id) ?? [],
        stockItemIds: receiptItems
          .filter((r) => r.receiptId === b.bill.receiptId)
          .map((r) => r.stockItemId),
        credits: myCredits.map((c) => ({
          id: c.id,
          billId: c.billId,
          amountMinor: c.amountMinor,
          reason: c.reason,
          creditNumber: c.creditNumber,
          stockItemId: c.stockItemId,
          qtyMilli: c.qtyMilli,
          billLineId: c.billLineId,
          createdByName: c.createdByName,
          createdAt: c.createdAt.toISOString(),
        })),
      };
    });
  }

  /** What a bill still owes: its total less payments and credit notes (call under the bill's advisory lock). */
  async function owedOn(tx: Tx, bill: typeof supplierBills.$inferSelect): Promise<number> {
    const [paidRow] = await tx
      .select({ paid: sql<string>`coalesce(sum(${supplierPayments.amountMinor}), 0)` })
      .from(supplierPayments)
      .where(eq(supplierPayments.billId, bill.id));
    const [creditRow] = await tx
      .select({ credited: sql<string>`coalesce(sum(${supplierCredits.amountMinor}), 0)` })
      .from(supplierCredits)
      .where(eq(supplierCredits.billId, bill.id));
    return bill.totalMinor - Number(paidRow?.paid ?? 0) - Number(creditRow?.credited ?? 0);
  }

  /**
   * Requests about one record queue here until the first has committed. The runtime role cannot lock an insert-only
   * row, and a form sent twice at once has no row to lock yet.
   */
  const queueOn = (tx: Tx, id: string) =>
    tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);

  /** The books are the whole business's, so only somebody with all its locations sees them. */
  const isWide = (req: FastifyRequest) => req.user.lid === null;

  /** The entries behind a bill, its payments and its credit notes. */
  async function booksOf(tx: Tx, row: BillRow, bill: SupplierBill) {
    const settled = [...bill.payments.map((p) => p.id), ...bill.credits.map((c) => c.id)];
    const entries = await tx
      .select()
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.businessId, row.businessId),
          inArray(journalEntries.sourceType, [
            row.receiptId ? 'goods_receipt' : 'supplier_bill',
            'supplier_payment',
            'supplier_credit',
          ]),
          inArray(journalEntries.sourceId, [row.receiptId ?? row.id, ...settled]),
        ),
      );
    const named = (e: (typeof entries)[number]) => ({ id: e.id, ref: journalRef(e.entryNo ?? 0) });
    const own = entries.find((e) => e.sourceId === (row.receiptId ?? row.id));
    const lines = own
      ? await tx
          .select({
            accountId: accounts.id,
            code: accounts.code,
            name: accounts.name,
            debitMinor: journalLines.debitMinor,
            creditMinor: journalLines.creditMinor,
          })
          .from(journalLines)
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(eq(journalLines.entryId, own.id))
          .orderBy(desc(sql`${journalLines.debitMinor} > 0`), asc(accounts.code))
      : [];
    return {
      entry: own ? { ...named(own), lines } : null,
      settled: Object.fromEntries(
        entries.filter((e) => e !== own).map((e) => [e.sourceId!, named(e)]),
      ),
    };
  }

  /** The accounts a line of a typed bill can go to: what cash from the drawer may be spent on. */
  async function billAccounts(tx: Tx, businessId: string) {
    const rows = await tx
      .select()
      .from(accounts)
      .where(eq(accounts.businessId, businessId))
      .orderBy(asc(accounts.code));
    return rows
      .filter(isDrawerExpenseAccount)
      .map((a) => ({ id: a.id, code: a.code, name: a.name }));
  }

  app.get(
    '/locations/:locationId/bill-accounts',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'The expense accounts a line of a typed bill can go to: names only, no balances',
        security: bearer,
        params: locationParam,
        response: { 200: billAccountsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        return { accounts: await billAccounts(tx, place.location.businessId) };
      }),
  );

  app.get(
    '/locations/:locationId/supplier-bills',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Bills of a location by due date, with their payments',
        security: bearer,
        params: locationParam,
        response: { 200: supplierBillsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        return {
          bills: await loadBills(tx, eq(supplierBills.locationId, req.params.locationId), () =>
            place.today(),
          ),
        };
      }),
  );

  app.get(
    '/supplier-bills/:id',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary:
          'One bill: what was bought, its payments and credit notes, and their journal entries for people who may see the books',
        security: bearer,
        params: idParam,
        response: { 200: supplierBillDetailSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .select()
          .from(supplierBills)
          .where(eq(supplierBills.id, req.params.id));
        if (!row) throw notFound('Bill not found');
        const place = await placeOf(tx, req, row.locationId);
        const [bill] = await loadBills(tx, eq(supplierBills.id, row.id), () => place.today());
        const seesBooks = req.user.perms.includes('finance:view') && isWide(req);
        return { bill: bill!, books: seesBooks ? await booksOf(tx, row, bill!) : null };
      }),
  );

  app.post(
    '/locations/:locationId/supplier-bills',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary:
          'Enter a bill for things that are not stock (cleaning supplies, repairs), in lines: each goes to an expense account',
        security: bearer,
        params: locationParam,
        body: expenseBillInputSchema,
        response: { 200: supplierBillSchema, 201: supplierBillSchema, ...errors },
      },
    },
    async (req, reply) => {
      const result = await withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const [supplier] = await tx
          .select()
          .from(suppliers)
          .where(
            and(
              eq(suppliers.id, req.body.supplierId),
              eq(suppliers.businessId, place.location.businessId),
            ),
          );
        if (!supplier)
          throw new AppError(400, 'INVALID_REFERENCE', 'Unknown supplier for this business');
        const allowed = await billAccounts(tx, place.location.businessId);
        const { id, invoiceTotalMinor } = req.body;
        // Before phase 8 HQ sent one description, amount and account code: that is a bill of one line.
        const typed: BillLineInput[] = req.body.lines ?? [
          {
            description: req.body.description!,
            accountId: allowed.find((a) => a.code === req.body.accountCode)?.id ?? '',
            qtyMilli: 1_000,
            unitPriceMinor: req.body.amountMinor!,
            taxRatePpm: 0,
          },
        ];
        if (typed.some((l) => !allowed.some((a) => a.id === l.accountId)))
          throw new AppError(
            400,
            'NOT_AN_EXPENSE_ACCOUNT',
            'Choose an expense account for each line. Goods you keep in stock come in through a purchase order',
          );
        const lines = typed.map((l, i) => {
          const { discountMinor, taxMinor, totalMinor } = workOutBillLine(l);
          return {
            lineNo: i + 1,
            description: l.description,
            accountId: l.accountId,
            qtyMilli: l.qtyMilli,
            unitPriceMinor: l.unitPriceMinor,
            discountPpm: l.discountPpm ?? null,
            discountMinor,
            taxRatePpm: l.taxRatePpm,
            taxMinor,
            totalMinor,
          };
        });
        const total = lines.reduce((n, l) => n + l.totalMinor, 0);
        if (invoiceTotalMinor !== undefined && invoiceTotalMinor !== total)
          throw new AppError(
            400,
            'TOTAL_MISMATCH',
            `The lines add up to ${formatMinor(total)}, the invoice says ${formatMinor(invoiceTotalMinor)}`,
          );
        if (total === 0)
          throw new AppError(
            400,
            'NOTHING_OWED',
            'A bill of $0.00 owes nothing: there is no bill to save',
          );
        const billDate = req.body.billDate ?? place.today();
        if (id) {
          await queueOn(tx, id);
          const [before] = await tx.select().from(supplierBills).where(eq(supplierBills.id, id));
          if (before) {
            const [out] = await loadBills(tx, eq(supplierBills.id, id), () => place.today());
            const text = (l: LineTyped) =>
              JSON.stringify([
                l.lineNo,
                l.description,
                l.accountId,
                l.qtyMilli,
                l.unitPriceMinor,
                l.discountPpm,
                l.discountMinor,
                l.taxRatePpm ?? 0,
                l.taxMinor,
              ]);
            const same =
              before.locationId === place.location.id &&
              before.supplierId === supplier.id &&
              before.invoiceNumber === (req.body.invoiceNumber || null) &&
              // no day given = the day it was first sent, so a repeat after midnight is still the same bill
              (!req.body.billDate || before.billDate === req.body.billDate) &&
              out!.lines.map(text).join() === lines.map(text).join();
            if (!same) throw conflict('This form was already used for another bill', 'BILL_EXISTS');
            return { bill: out!, isNew: false };
          }
        }
        // What the lists and the entry call it: its first line, and how many more there are.
        const description =
          lines.length === 1
            ? lines[0]!.description
            : `${lines[0]!.description} and ${lines.length - 1} more`;
        const [bill] = await tx
          .insert(supplierBills)
          .values({
            id,
            orgId: req.user.org,
            businessId: place.location.businessId,
            locationId: place.location.id,
            supplierId: supplier.id,
            kind: 'expense',
            invoiceNumber: req.body.invoiceNumber || null,
            description,
            billDate,
            dueDate: addDays(billDate, supplier.paymentTermsDays),
            totalMinor: total,
            lineCount: lines.length,
            createdByName: await whoAmI(tx, req.user.mid),
            createdByMembershipId: req.user.mid,
          })
          .returning();
        await tx
          .insert(supplierBillLines)
          .values(lines.map((l) => ({ ...l, orgId: req.user.org, billId: bill!.id })));
        const account = await ledger.accountsByCode(tx, place.location.businessId);
        await ledger.postInTx(
          tx,
          supplierBillEntry({
            orgId: req.user.org,
            businessId: place.location.businessId,
            locationId: place.location.id,
            entryDate: billDate,
            currency: place.currency,
            billId: bill!.id,
            supplierName: supplier.name,
            description,
            lines: lines.map((l) => ({ accountId: l.accountId, amountMinor: l.totalMinor })),
            payableAccountId: account('2300'),
          }),
        );
        const [out] = await loadBills(tx, eq(supplierBills.id, bill!.id), () => place.today());
        return { bill: out!, isNew: true };
      });
      return reply.code(result.isNew ? 201 : 200).send(result.bill);
    },
  );

  app.post(
    '/supplier-bills/:id/payments',
    {
      // Not marked with the plan's feature: after a downgrade what is already owed can still be paid.
      preHandler: manage,
      schema: {
        tags: ['purchasing'],
        summary:
          'Pay a bill, in full or in part, from the bank or from the open drawer (a paid-out)',
        security: bearer,
        params: idParam,
        body: payBillInputSchema,
        response: { 200: supplierBillSchema, 201: supplierBillSchema, ...errors },
      },
    },
    async (req, reply) => {
      const result = await withTenant(db, req.user.org, async (tx) => {
        const [bill] = await tx
          .select()
          .from(supplierBills)
          .where(eq(supplierBills.id, req.params.id));
        if (!bill) throw notFound('Bill not found');
        const place = await placeOf(tx, req, bill.locationId);
        await queueOn(tx, bill.id);
        const { id } = req.body;
        // Before the balance: a payment sent again may be the one that settled the bill.
        const [before] = id
          ? await tx.select().from(supplierPayments).where(eq(supplierPayments.id, id))
          : [];
        if (before) {
          const same =
            before.billId === bill.id &&
            before.method === req.body.method &&
            before.amountMinor === req.body.amountMinor &&
            before.reference === (req.body.reference || null);
          if (!same)
            throw conflict('This form was already used for another payment', 'PAYMENT_EXISTS');
          const [out] = await loadBills(tx, eq(supplierBills.id, bill.id), () => place.today());
          return { bill: out!, isNew: false };
        }
        const balance = await owedOn(tx, bill);
        if (req.body.amountMinor > balance)
          throw conflict(
            balance === 0 ? 'This bill is already paid' : 'That is more than is still owed',
            balance === 0 ? 'ALREADY_PAID' : 'OVERPAYMENT',
          );
        const [supplier] = await tx
          .select()
          .from(suppliers)
          .where(eq(suppliers.id, bill.supplierId));
        const who = await whoAmI(tx, req.user.mid);
        const entryDate = place.today();

        let cashMovementId: string | null = null;
        if (req.body.method === 'cash') {
          cashMovementId = await payFromDrawer(tx, {
            orgId: bill.orgId,
            locationId: bill.locationId,
            amountMinor: req.body.amountMinor,
            reason: `Supplier payment: ${supplier?.name ?? ''}`,
            byName: who,
          });
        }

        const [payment] = await tx
          .insert(supplierPayments)
          .values({
            id,
            orgId: bill.orgId,
            billId: bill.id,
            method: req.body.method,
            amountMinor: req.body.amountMinor,
            reference: req.body.reference || null,
            entryDate,
            byName: who,
            byMembershipId: req.user.mid,
            cashMovementId,
          })
          .returning();
        const account = await ledger.accountsByCode(tx, bill.businessId);
        // From the drawer this replaces the paid-out entry the drawer would post: the money is settling a debt.
        await ledger.postInTx(
          tx,
          supplierPaymentEntry({
            orgId: bill.orgId,
            businessId: bill.businessId,
            locationId: bill.locationId,
            entryDate,
            currency: place.currency,
            paymentId: payment!.id,
            supplierName: supplier?.name ?? '',
            amountMinor: req.body.amountMinor,
            payableAccountId: account('2300'),
            paidFromAccountId: account(req.body.method === 'cash' ? '1000' : '1100'),
          }),
        );
        const [out] = await loadBills(tx, eq(supplierBills.id, bill.id), () => place.today());
        return { bill: out!, isNew: true };
      });
      return reply.code(result.isNew ? 201 : 200).send(result.bill);
    },
  );

  app.post(
    '/supplier-bills/:id/credits',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary:
          "Record a supplier's credit note against a bill: it owes less, and the value comes off the stock item (goods sent back, or a price allowance) or the account of the bill's line",
        security: bearer,
        params: idParam,
        body: supplierCreditInputSchema,
        response: { 200: supplierBillSchema, 201: supplierBillSchema, ...errors },
      },
    },
    async (req, reply) => {
      const result = await withTenant(db, req.user.org, async (tx) => {
        const [bill] = await tx
          .select()
          .from(supplierBills)
          .where(eq(supplierBills.id, req.params.id));
        if (!bill) throw notFound('Bill not found');
        const place = await placeOf(tx, req, bill.locationId);
        // the same queue as payments: a credit and a payment of one bill never both take the last of the balance
        await queueOn(tx, bill.id);
        const amount = req.body.amountMinor;
        const isGoods = bill.kind === 'goods';
        const { id } = req.body;
        const [before] = id
          ? await tx.select().from(supplierCredits).where(eq(supplierCredits.id, id))
          : [];
        if (before) {
          const same =
            before.billId === bill.id &&
            before.amountMinor === amount &&
            before.reason === req.body.reason &&
            before.creditNumber === (req.body.creditNumber || null) &&
            // without a line: the only one the bill has
            (!req.body.billLineId || before.billLineId === req.body.billLineId) &&
            before.stockItemId === (isGoods ? (req.body.stockItemId ?? null) : null) &&
            before.qtyMilli === (isGoods ? req.body.qtyMilli : 0);
          if (!same)
            throw conflict('This form was already used for another credit note', 'CREDIT_EXISTS');
          const [out] = await loadBills(tx, eq(supplierBills.id, bill.id), () => place.today());
          return { bill: out!, isNew: false };
        }
        const balance = await owedOn(tx, bill);
        if (amount > balance)
          throw conflict(
            balance === 0
              ? 'This bill is settled already'
              : 'A credit note cannot be more than is still owed',
            'MORE_THAN_OWED',
          );
        const [supplier] = await tx
          .select()
          .from(suppliers)
          .where(eq(suppliers.id, bill.supplierId));
        const who = await whoAmI(tx, req.user.mid);
        const account = await ledger.accountsByCode(tx, bill.businessId);
        const qty = req.body.qtyMilli;
        let stockPart:
          | { inventoryAccountId: string; inventoryMinor: number; costOfSalesAccountId: string }
          | undefined;
        let expenseAccountId: string | undefined;
        let billLineId: string | null = null;
        if (!isGoods && bill.lineCount > 0) {
          const [mine] = await loadBills(tx, eq(supplierBills.id, bill.id), () => place.today());
          const line = req.body.billLineId
            ? mine!.lines.find((l) => l.id === req.body.billLineId)
            : mine!.lines.length === 1
              ? mine!.lines[0]
              : null;
          if (line === null)
            throw new AppError(400, 'LINE_REQUIRED', 'Say which line the credit note is for');
          if (!line) throw new AppError(400, 'NOT_ON_BILL', 'That line is not on this bill');
          const left = line.totalMinor - line.creditedMinor;
          if (amount > left)
            throw conflict(
              left === 0
                ? 'All of that line has been credited already'
                : `Only ${formatMinor(left)} of that line is left to credit`,
              'MORE_THAN_LINE',
            );
          billLineId = line.id;
          expenseAccountId = line.accountId!;
        } else if (req.body.billLineId)
          throw new AppError(400, 'NOT_ON_BILL', 'That line is not on this bill');

        const [credit] = await tx
          .insert(supplierCredits)
          .values({
            id,
            orgId: bill.orgId,
            businessId: bill.businessId,
            locationId: bill.locationId,
            billId: bill.id,
            amountMinor: amount,
            reason: req.body.reason,
            creditNumber: req.body.creditNumber || null,
            stockItemId: isGoods ? (req.body.stockItemId ?? null) : null,
            qtyMilli: isGoods ? qty : 0,
            billLineId,
            createdByName: who,
            byMembershipId: req.user.mid,
          })
          .returning();

        if (isGoods) {
          const itemId = req.body.stockItemId ?? null;
          if (!itemId)
            throw new AppError(400, 'ITEM_REQUIRED', 'Say which stock item the credit note is for');
          const [onBill] = await tx
            .select({ id: goodsReceiptLines.id })
            .from(goodsReceiptLines)
            .where(
              and(
                eq(goodsReceiptLines.receiptId, bill.receiptId!),
                eq(goodsReceiptLines.stockItemId, itemId),
              ),
            )
            .limit(1);
          if (!onBill)
            throw new AppError(400, 'NOT_ON_BILL', 'That stock item is not on this bill');
          const [item] = await tx.select().from(stockItems).where(eq(stockItems.id, itemId));
          const key = {
            orgId: bill.orgId,
            businessId: bill.businessId,
            locationId: bill.locationId,
            stockItemId: itemId,
          };
          const store = await chosenPlace(tx, bill.locationId, req.body.placeId);
          const level = await lockLevel(tx, key);
          let out: { qtyMilli: number; valueMinor: number } | null = null;
          let after = level;
          if (qty > 0) {
            // goods sent back leave at their book value
            await assertHeld(tx, store, item!, qty);
            const step = issue(level, qty);
            out = step.movement;
            after = step.level;
          } else {
            // an allowance lowers the value of what is still on hand; on stock already used it is a cost saving
            const off = level.qtyMilli > 0 ? Math.min(amount, level.valueMinor) : 0;
            if (off > 0) {
              out = { qtyMilli: 0, valueMinor: -off };
              after = { qtyMilli: level.qtyMilli, valueMinor: level.valueMinor - off };
            }
          }
          if (out)
            await recordStep(
              tx,
              { ...key, placeId: store.id },
              { level: after, movement: out },
              {
                kind: 'supplier_credit',
                occurredAt: new Date(),
                sourceType: 'supplier_credit',
                sourceId: credit!.id,
                note: `Credit note from ${supplier?.name ?? 'supplier'}: ${req.body.reason}`,
                byName: who,
              },
            );
          const cat = item!.category as StockCategory;
          stockPart = {
            inventoryAccountId: account(INVENTORY_ACCOUNT[cat]),
            inventoryMinor: out ? -out.valueMinor : 0,
            costOfSalesAccountId: account(COST_OF_SALES_ACCOUNT[cat]),
          };
        } else {
          // a bill from before there were lines: the one account it was entered against
          expenseAccountId ??=
            (await accountsOfOldBills(tx, [bill.id])).get(bill.id)?.id ?? account('6300');
        }

        await ledger.postInTx(
          tx,
          supplierCreditEntry({
            orgId: bill.orgId,
            businessId: bill.businessId,
            locationId: bill.locationId,
            entryDate: place.today(),
            currency: place.currency,
            creditId: credit!.id,
            supplierName: supplier?.name ?? 'supplier',
            amountMinor: amount,
            payableAccountId: account('2300'),
            stock: stockPart,
            expenseAccountId,
          }),
        );
        const [out] = await loadBills(tx, eq(supplierBills.id, bill.id), () => place.today());
        return { bill: out!, isNew: true };
      });
      return reply.code(result.isNew ? 201 : 200).send(result.bill);
    },
  );

  app.get(
    '/businesses/:businessId/supplier-balances',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary:
          'What the business owes each supplier across its locations, and account 2300 beside it for people who may see the books',
        security: bearer,
        params: businessParam,
        response: { 200: supplierBalancesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [biz] = await tx
          .select({ id: businesses.id })
          .from(businesses)
          .where(eq(businesses.id, req.params.businessId));
        if (!biz) throw notFound('Business not found');
        const c = req.user;
        if (c.bid !== null && c.bid !== biz.id)
          throw forbidden('No access to this business', 'FORBIDDEN');
        // A bill is overdue by its own location's day, as on the bills page.
        const places = await tx
          .select({ id: locations.id, tz: locations.timezone, rollover: locations.dayRolloverHour })
          .from(locations)
          .where(eq(locations.businessId, biz.id));
        const now = new Date();
        const today = new Map(places.map((p) => [p.id, tradingDay(now, p.tz, p.rollover)]));
        const bills = await loadBills(
          tx,
          eq(supplierBills.businessId, biz.id),
          (locationId) => today.get(locationId)!,
          false,
        );
        const map = new Map<string, { owed: number; open: number; overdue: number }>();
        for (const b of bills) {
          if (c.lid !== null && c.lid !== b.locationId) continue;
          const cur = map.get(b.supplierId) ?? { owed: 0, open: 0, overdue: 0 };
          cur.owed += b.balanceMinor;
          if (b.balanceMinor > 0) cur.open += 1;
          if (b.status === 'overdue') cur.overdue += 1;
          map.set(b.supplierId, cur);
        }
        const seesBooks = c.perms.includes('finance:view') && isWide(req);
        return {
          account: await namedAccount(tx, biz.id, '2300'),
          books: seesBooks ? await suppliersAgainstBooks(tx, biz.id) : null,
          balances: [...map].map(([supplierId, v]) => ({
            supplierId,
            owedMinor: v.owed,
            openBills: v.open,
            overdueBills: v.overdue,
          })),
        };
      }),
  );
};
