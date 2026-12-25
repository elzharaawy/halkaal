import { schema } from '@tably/db/pg';
import { eq, ne } from 'drizzle-orm';
import { manualChange } from '../billing/manual';
import { setPlanPrice } from '../billing/set-price';
import type { Db } from '../db';

/** Made-up prices: production mode refuses to start with the placeholders. */
const TEST_PRICES = { core: 4_900, pro: 9_900 } as const;
const BY = 'Test copy setup';

/** Demo data never goes in next to somebody's records. */
export async function assertOnlyDemo(db: Db, demoOrgId: string): Promise<void> {
  const [other] = await db
    .select({ id: schema.organisations.id })
    .from(schema.organisations)
    .where(ne(schema.organisations.id, demoOrgId))
    .limit(1);
  if (other)
    throw new Error('This database holds another organisation: refusing to add demo data to it');
}

/** What a test copy needs besides the demo data: plan prices, and a plan that does not run out in the middle of a test. */
export async function seedStagingPlan(db: Db, orgId: string, now = new Date()): Promise<void> {
  for (const [key, priceMinor] of Object.entries(TEST_PRICES)) {
    const [plan] = await db
      .select({ placeholder: schema.plans.priceIsPlaceholder })
      .from(schema.plans)
      .where(eq(schema.plans.key, key));
    if (plan?.placeholder) await setPlanPrice(db, { key, priceMinor, by: BY });
  }
  const [subscription] = await db
    .select({ status: schema.subscriptions.status })
    .from(schema.subscriptions)
    .where(eq(schema.subscriptions.orgId, orgId));
  if (subscription?.status !== 'trialing') return;
  const until = new Date(now.getTime() + 2 * 365 * 86_400_000).toISOString().slice(0, 10);
  await manualChange(
    db,
    {
      org: orgId,
      action: 'activate',
      planKey: 'pro',
      until,
      by: BY,
      reason: 'Test copy: demo data only, nobody pays',
      osUser: 'staging',
    },
    { apply: true },
  );
}
