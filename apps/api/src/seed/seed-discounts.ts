import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const { discounts } = schema;

const LIST = [
  { name: 'Regular guest', kind: 'percent', value: 100_000 },
  { name: 'Neighbors', kind: 'percent', value: 50_000 },
  { name: 'Long wait', kind: 'amount', value: 200 },
  { name: 'Staff meal', kind: 'percent', value: 500_000 },
  { name: 'Something was wrong', kind: 'percent', value: 200_000 },
] as const;

/** Five discounts for a demo business that has none (design `terminal-discount`). Runs as the schema owner. */
export async function seedDemoDiscounts(db: Db, orgId: string, businessId: string) {
  const [any] = await db
    .select({ id: discounts.id })
    .from(discounts)
    .where(eq(discounts.businessId, businessId))
    .limit(1);
  if (any) return false;
  const now = Date.now();
  await db
    .insert(discounts)
    .values(LIST.map((d, i) => ({ ...d, orgId, businessId, createdAt: new Date(now + i) })));
  return true;
}
