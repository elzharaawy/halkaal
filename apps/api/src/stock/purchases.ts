import { schema } from '@tably/db/pg';
import {
  INVENTORY_ACCOUNT,
  lineTotalMinor,
  type PurchaseOrderStatus,
  type PurchaseOrderSummary,
  type StockCategory,
  type SupplierBill,
  type SupplierBillLine,
} from '@tably/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db';

/** Reading purchase orders and supplier bills: the purchasing routes and the inventory dashboard use the same. */

const {
  accounts,
  stockItems,
  stockItemUnits,
  suppliers,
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

type OrderRow = typeof purchaseOrders.$inferSelect;
type BillRow = typeof supplierBills.$inferSelect;

/** The lines of purchase orders, in their order. */
export async function orderLinesOf(tx: Tx, orderIds: string[]) {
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

/** Purchase orders with their supplier and totals. */
export async function orderSummaries(tx: Tx, rows: OrderRow[]): Promise<PurchaseOrderSummary[]> {
  const ids = rows.map((r) => r.id);
  const lines = await orderLinesOf(tx, ids);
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

const accountCols = { id: accounts.id, code: accounts.code, name: accounts.name };

/** The account a bill from before there were lines was entered against: the debit of its entry. */
export async function accountsOfOldBills(tx: Tx, billIds: string[]) {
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

export async function loadBills(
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
