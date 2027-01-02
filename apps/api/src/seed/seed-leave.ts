import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const { leavePolicies } = schema;
const H = 3600;

/**
 * Demo leave policies (phase 6 slice 6): paid time off Tably keeps (1 hour per 30 hours worked, at most 80 hours, 40
 * carried into a new year), sick leave the payroll provider keeps, and unpaid leave. Skips a business that has any.
 */
export async function seedDemoLeave(
  db: Db,
  ids: { orgId: string; businessId: string },
): Promise<boolean> {
  const existing = await db
    .select({ id: leavePolicies.id })
    .from(leavePolicies)
    .where(eq(leavePolicies.businessId, ids.businessId))
    .limit(1);
  if (existing.length > 0) return false;
  const base = { orgId: ids.orgId, businessId: ids.businessId, updatedByName: 'Tably demo' };
  await db.insert(leavePolicies).values([
    {
      ...base,
      name: 'Paid time off',
      kind: 'pto',
      trackedBy: 'tably',
      accrualPpm: 33_333,
      capSeconds: 80 * H,
      carryOverSeconds: 40 * H,
    },
    { ...base, name: 'Sick leave', kind: 'sick', trackedBy: 'provider' },
    { ...base, name: 'Unpaid leave', kind: 'unpaid', trackedBy: 'none' },
  ]);
  return true;
}
