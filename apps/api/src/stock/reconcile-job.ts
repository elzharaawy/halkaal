import { schema } from '@tably/db/pg';
import { type StockReconciliation } from '@tably/domain';
import { desc, eq, sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '../db';
import { reconcileStock } from './levels';

const { stockReconciliations } = schema;

type Row = typeof stockReconciliations.$inferSelect;

export const toReconciliation = (r: Row): StockReconciliation => ({
  id: r.id,
  businessId: r.businessId,
  ok: r.ok,
  problems: r.problems,
  byName: r.byName,
  checkedAt: r.checkedAt.toISOString(),
});

/** Check one business now (levels = movements, inventory accounts = stock value) and keep the result. */
export async function recordReconciliation(
  tx: Tx,
  orgId: string,
  businessId: string,
  byName: string | null,
): Promise<StockReconciliation> {
  const problems = await reconcileStock(tx, businessId);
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
 * The hourly job: every business that keeps stock, each in its own tenant transaction. The list comes from the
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
