import { schema } from '@tably/db/pg';
import { DEFAULT_CREDIT } from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const { customers, guestAccounts } = schema;

/** Three made-up customers, two with a guest credit account and nothing owed. Skips a business that has any. */
export async function seedDemoCustomers(
  db: Db,
  ids: { orgId: string; businessId: string },
): Promise<boolean> {
  const existing = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.businessId, ids.businessId))
    .limit(1);
  if (existing.length > 0) return false;
  const base = { ...ids, addedByName: 'Tably demo', consentOn: '2026-12-01' };
  const added = await db
    .insert(customers)
    .values([
      { ...base, name: 'Dana Whitfield', phone: '(212) 555-0142', email: 'dana@example.com' },
      {
        ...base,
        name: 'Harbor Dental',
        isCompany: true,
        phone: '(212) 555-0117',
        email: 'office@example.com',
      },
      { ...base, name: 'Mei Tanaka', phone: '(212) 555-0129' },
    ])
    .returning({ id: customers.id, name: customers.name });
  const account = (name: string, limitMinor: number) => ({
    ...ids,
    customerId: added.find((c) => c.name === name)!.id,
    limitMinor,
    dueDays: DEFAULT_CREDIT.dueDays,
    openedByName: 'Tably demo',
  });
  await db
    .insert(guestAccounts)
    .values([
      account('Dana Whitfield', DEFAULT_CREDIT.limitMinor),
      account('Harbor Dental', 100_000),
    ]);
  return true;
}
