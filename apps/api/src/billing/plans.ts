import { schema } from '@tably/db/pg';
import {
  accessOf,
  entitled,
  FEATURE_LABELS,
  graceEndsAt,
  MANUAL_PROCESSOR,
  trialDaysLeft,
  type Feature,
  type Plan,
  type PlanKey,
  type SubscriptionState,
  type SubscriptionStatus,
  type SubscriptionView,
} from '@tably/domain';
import { and, asc, count, eq } from 'drizzle-orm';
import { conflict } from '../authz';
import type { Db, Tx } from '../db';
import { AppError } from '../errors';

const { plans, subscriptions, locations } = schema;

/**
 * Plans and entitlements (phase 7 slice 1). Routes that start something a plan pays for call `requireFeature` inside
 * their tenant transaction; creating a venue calls `assertLocationRoom`. Neither ever stops a venue mid-service: the
 * POS, KDS and a paired Relay are not checked here.
 */

const planOf = (row: typeof plans.$inferSelect): Plan => ({
  key: row.key as PlanKey,
  name: row.name,
  description: row.description,
  priceMinor: row.priceMinor,
  priceIsPlaceholder: row.priceIsPlaceholder,
  features: row.features as Feature[],
  maxLocations: row.maxLocations,
});

export async function allPlans(tx: Tx | Db): Promise<Plan[]> {
  const rows = await tx.select().from(plans).orderBy(asc(plans.sortOrder), asc(plans.key));
  return rows.map(planOf);
}

/** A plan with the processor's price id (kept off the API: clients never need it). */
export async function planForCheckout(
  db: Db,
  key: string,
): Promise<{ plan: Plan; processorPriceId: string | null } | null> {
  const [row] = await db.select().from(plans).where(eq(plans.key, key));
  return row ? { plan: planOf(row), processorPriceId: row.processorPriceId } : null;
}

export interface LoadedSubscription {
  state: SubscriptionState;
  row: typeof subscriptions.$inferSelect;
  plan: Plan;
}

export async function loadSubscription(tx: Tx, orgId: string): Promise<LoadedSubscription> {
  const [found] = await tx
    .select({ sub: subscriptions, plan: plans })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.key, subscriptions.planKey))
    .where(eq(subscriptions.orgId, orgId));
  if (!found) throw new AppError(403, 'NO_SUBSCRIPTION', 'This organisation has no Tably plan', {});
  const { sub, plan } = found;
  return {
    row: sub,
    plan: planOf(plan),
    state: {
      planKey: sub.planKey as PlanKey,
      status: sub.status as SubscriptionStatus,
      trialEndsAt: sub.trialEndsAt,
      pastDueSince: sub.pastDueSince,
      paidUntil: sub.processor === MANUAL_PROCESSOR ? sub.currentPeriodEnd : null,
    },
  };
}

/** 403 `NOT_IN_PLAN` unless the organisation's plan includes the feature and HQ is not read-only. */
export async function requireFeature(
  tx: Tx,
  orgId: string,
  feature: Feature,
  now = new Date(),
): Promise<void> {
  const { state, plan } = await loadSubscription(tx, orgId);
  if (entitled(state, plan, feature, now)) return;
  const readOnly = accessOf(state, now) === 'read_only';
  throw new AppError(
    403,
    'NOT_IN_PLAN',
    readOnly
      ? `${FEATURE_LABELS[feature]} is paused until the subscription is paid`
      : `${FEATURE_LABELS[feature]} is not in the ${plan.name} plan`,
    { feature, plan: plan.key },
  );
}

export async function venuesInUse(tx: Tx, orgId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.kind, 'venue')));
  return Number(row?.n ?? 0);
}

/** The organisation's own limit when Tably's operator set one, else the plan's; null = no limit. */
export const locationLimitOf = ({ row, plan }: LoadedSubscription): number | null =>
  row.locationLimit ?? plan.maxLocations;

/** 409 `LOCATION_LIMIT` when another venue would pass the plan's limit (head offices do not count). */
export async function assertLocationRoom(tx: Tx, orgId: string): Promise<void> {
  const loaded = await loadSubscription(tx, orgId);
  const limit = locationLimitOf(loaded);
  if (limit === null) return;
  if ((await venuesInUse(tx, orgId)) >= limit)
    throw conflict(
      `Your ${loaded.plan.name} plan allows ${limit} locations; change the plan to add another`,
      'LOCATION_LIMIT',
    );
}

export async function subscriptionView(
  tx: Tx,
  orgId: string,
  processor: string | null,
  now = new Date(),
  billingContact: string | null = null,
): Promise<SubscriptionView> {
  const loaded = await loadSubscription(tx, orgId);
  const { state, row, plan } = loaded;
  return {
    plan,
    status: state.status,
    access: accessOf(state, now),
    trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
    trialDaysLeft: trialDaysLeft(state, now),
    pastDueSince: row.pastDueSince?.toISOString() ?? null,
    graceEndsAt: graceEndsAt(state)?.toISOString() ?? null,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    locationsUsed: await venuesInUse(tx, orgId),
    locationLimit: locationLimitOf(loaded),
    processor,
    billingContact: processor ? null : billingContact,
    manual: row.processor === MANUAL_PROCESSOR,
    hasBillingAccount:
      processor !== null && row.processor === processor && row.processorCustomerId !== null,
    testMode: processor !== null,
    plans: await allPlans(tx),
  };
}

/** Plans whose price is still the seeded placeholder. */
export async function placeholderPlans(db: Db | Tx): Promise<string[]> {
  const rows = await db
    .select({ key: plans.key })
    .from(plans)
    .where(eq(plans.priceIsPlaceholder, true))
    .orderBy(asc(plans.sortOrder));
  return rows.map((r) => r.key);
}

/** Going live is blocked until every plan has a real price (§14.5): production refuses to start. */
export async function assertPricesSet(db: Db): Promise<void> {
  const keys = await placeholderPlans(db);
  if (keys.length > 0)
    throw new Error(
      `Plan prices are not set (${keys.join(', ')}): run \`pnpm --filter @tably/api plans:set-price <plan> <dollars>\` before going live`,
    );
}
