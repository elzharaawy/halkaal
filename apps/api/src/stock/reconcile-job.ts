import { isDeepStrictEqual } from 'node:util';
import { schema } from '@tably/db/pg';
import { addDays, formatMinor, tradingDay, type StockReconciliation } from '@tably/domain';
import { desc, eq, sql } from 'drizzle-orm';
import { creditAgainstBooks, loadAccounts } from '../customers/accounts';
import { accountTaken } from '../customers/staff-accounts';
import { withTenant, type Db, type Tx } from '../db';
import { reconcileAssets } from '../finance/assets';
import { balanceOf } from '../finance/bank';
import { reconcileSuppliers } from '../finance/payables';
import { freshSalesSummary, ledgerSales, loadSalesSummary } from '../reports/sales';
import { reconcileStock, type StockDiscrepancy } from './levels';

const { locations, stockReconciliations } = schema;

/** Days of sales the hourly check compares with the books (invariant 2 of docs/phase-5-plan.md). */
export const SALES_CHECK_DAYS = 7;

/**
 * The sales summary of each location's last `SALES_CHECK_DAYS` trading days against its sale and refund entries:
 * net, sales tax and tips must be equal to the cent.
 */
export async function reconcileSales(tx: Tx, businessId: string, now = new Date()) {
  const problems: StockDiscrepancy[] = [];
  const locs = await tx.select().from(locations).where(eq(locations.businessId, businessId));
  for (const loc of locs) {
    const to = tradingDay(now, loc.timezone, loc.dayRolloverHour);
    const scope = { businessId, locations: [loc], from: addDays(to, 1 - SALES_CHECK_DAYS), to };
    const report = await freshSalesSummary(tx, scope);
    // invariant 3: the rollups (rebuilt first where their day changed) add up to the same summary
    if (!isDeepStrictEqual(await loadSalesSummary(tx, scope), report))
      problems.push({
        what: 'rollup_vs_fresh',
        detail: `${loc.name}, ${scope.from} to ${to}: the daily sales rollups differ from the orders and refunds`,
      });
    const books = await ledgerSales(tx, scope);
    const parts = (
      [
        ['net sales', report.netMinor, books.netMinor],
        ['sales tax', report.taxMinor, books.taxMinor],
        ['tips', report.tipsMinor, books.tipsMinor],
      ] as const
    ).filter(([, a, b]) => a !== b);
    if (parts.length)
      problems.push({
        what: 'sales_vs_ledger',
        detail: `${loc.name}, ${scope.from} to ${to}: ${parts
          .map(
            ([n, a, b]) =>
              `${n} ${formatMinor(a)} in the sales report, ${formatMinor(b)} in the books`,
          )
          .join('; ')}`,
      });
  }
  return problems;
}

/** What guests owe, bill by bill, against account 1050, and staff against 1060: equal to the cent. */
export async function reconcileCredit(tx: Tx, businessId: string): Promise<StockDiscrepancy[]> {
  const problems: StockDiscrepancy[] = [];
  for (const { who, code, what, name } of [
    { who: 'guests', code: '1050', what: 'guest_credit_vs_ledger', name: 'Guest credit' },
    { who: 'staff', code: '1060', what: 'staff_credit_vs_ledger', name: 'Staff credit' },
  ] as const) {
    // A business may use 1060 for something of its own: then nobody has a staff account.
    if (who === 'staff' && (await accountTaken(tx, businessId))) continue;
    const accounts = await loadAccounts(tx, businessId, undefined, who);
    const c = creditAgainstBooks(accounts.values(), await balanceOf(tx, businessId, code));
    if (!c.matchesBooks)
      problems.push({
        what,
        detail: `${name}: ${formatMinor(c.owedMinor - c.onOpenBillsMinor)} owed on closed bills, ${formatMinor(c.booksMinor)} in the books`,
      });
  }
  return problems;
}

type Row = typeof stockReconciliations.$inferSelect;

export const toReconciliation = (r: Row): StockReconciliation => ({
  id: r.id,
  businessId: r.businessId,
  ok: r.ok,
  problems: r.problems,
  byName: r.byName,
  checkedAt: r.checkedAt.toISOString(),
});

/**
 * Check one business now (levels = movements, inventory accounts = stock value, sales report = sale and refund
 * entries, guests' and staff's balances = accounts 1050 and 1060, suppliers' bills = account 2300, fixed assets = 1500 less
 * 1590) and keep the result.
 */
export async function recordReconciliation(
  tx: Tx,
  orgId: string,
  businessId: string,
  byName: string | null,
): Promise<StockReconciliation> {
  const problems = [
    ...(await reconcileStock(tx, businessId)),
    ...(await reconcileSales(tx, businessId)),
    ...(await reconcileCredit(tx, businessId)),
    ...(await reconcileSuppliers(tx, businessId)),
    ...(await reconcileAssets(tx, businessId)),
  ];
  const [row] = await tx
    .insert(stockReconciliations)
    .values({ orgId, businessId, ok: problems.length === 0, problems, byName })
    .returning();
  return toReconciliation(row!);
}

export async function latestReconciliation(
  tx: Tx,
  businessId: string,
): Promise<StockReconciliation | null> {
  const [row] = await tx
    .select()
    .from(stockReconciliations)
    .where(eq(stockReconciliations.businessId, businessId))
    .orderBy(desc(stockReconciliations.checkedAt), desc(stockReconciliations.id))
    .limit(1);
  return row ? toReconciliation(row) : null;
}

/**
 * The hourly job: every business that keeps stock or has supplier bills, each in its own tenant transaction. The list comes from the
 * SECURITY DEFINER `stock_reconcile_targets()` (ids only). Returns how many disagreed.
 */
export async function reconcileEveryBusiness(db: Db): Promise<{ checked: number; failed: number }> {
  const targets = await db.execute<{ org_id: string; business_id: string }>(
    sql`select org_id, business_id from stock_reconcile_targets()`,
  );
  let failed = 0;
  for (const t of targets.rows) {
    const r = await withTenant(db, t.org_id, (tx) =>
      recordReconciliation(tx, t.org_id, t.business_id, null),
    );
    if (!r.ok) failed++;
  }
  return { checked: targets.rows.length, failed };
}
