import { addDays } from '@tably/domain';
import { sql } from 'drizzle-orm';
import { withTenant, type Db } from '../db';
import { rebuildDays } from './sales';

/** How far back the job looks for days whose rollup no longer matches their entries. */
export const ROLLUP_LOOKBACK_DAYS = 35;

/**
 * The rollup job (phase 5 slice 2): every location and trading day since `ROLLUP_LOOKBACK_DAYS` ago whose sale and
 * refund entries changed since its rollup was built (a payment, a refund, a Relay batch, a late sale) is rebuilt,
 * each organisation in its own tenant transaction. The list comes from the SECURITY DEFINER
 * `sales_rollup_targets()` (ids and days only). Reports rebuild a stale day themselves too, so this only keeps
 * them warm.
 */
export async function rollStaleDays(
  db: Db,
  now = new Date(),
): Promise<{ organisations: number; days: number }> {
  const since = addDays(now.toISOString().slice(0, 10), -ROLLUP_LOOKBACK_DAYS);
  const targets = await db.execute<{ org_id: string; location_id: string; day: string }>(
    sql`select org_id, location_id, day::text as day from sales_rollup_targets(${since}::date)`,
  );
  const byOrg = new Map<string, { locationId: string; day: string }[]>();
  for (const t of targets.rows) {
    const list = byOrg.get(t.org_id) ?? [];
    list.push({ locationId: t.location_id, day: t.day });
    byOrg.set(t.org_id, list);
  }
  let days = 0;
  for (const [orgId, list] of byOrg)
    days += await withTenant(db, orgId, (tx) => rebuildDays(tx, list));
  return { organisations: byOrg.size, days };
}
