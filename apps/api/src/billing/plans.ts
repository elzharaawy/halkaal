import { schema } from '@tably/db/pg';
import {
  accessOf,
  entitled,
  FEATURE_LABELS,
  FEATURES,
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

const { devices, locations, payRuns, plans, stockItems, storefronts, subscriptions, suppliers } =
  schema;

/**
 * Plans and entitlements (phase 7 slice 1). Routes that belong to a plan's feature are marked `config: { feature }`
 * (`plan-guard.ts`); creating a venue calls `assertLocationRoom`. Neither ever stops a venue mid-service: the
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

/** The refusal for a feature the plan leaves out (HQ shows its upgrade page for this code). */
export const notInPlan = (feature: Feature, plan: Plan): AppError =>
  new AppError(403, 'NOT_IN_PLAN', `${FEATURE_LABELS[feature]} is not in the ${plan.name} plan`, {
    feature,
    plan: plan.key,
  });

/**
 * 403 `NOT_IN_PLAN` unless the organisation's plan includes the feature and HQ is not read-only. For a route that needs
 * it in one case only (publishing a storefront, not taking it down); a whole route is marked `config: { feature }`.
 */
export async function requireFeature(
  tx: Tx,
  orgId: string,
  feature: Feature,
  now = new Date(),
): Promise<void> {
  const { state, plan } = await loadSubscription(tx, orgId);
  if (entitled(state, plan, feature, now)) return;
  if (!plan.features.includes(feature)) throw notInPlan(feature, plan);
  throw new AppError(
    403,
    'NOT_IN_PLAN',
    `${FEATURE_LABELS[feature]} is paused until the subscription is paid`,
    { feature, plan: plan.key },
  );
}

/** Whether the organisation has ever used a feature: records it may still look at and export without the plan. */
export async function hasFeatureData(tx: Tx, feature: Feature): Promise<boolean> {
  const any = async (rows: Promise<unknown[]>) => (await rows).length > 0;
  switch (feature) {
    case 'inventory':
      return (
        (await any(tx.select({ id: stockItems.id }).from(stockItems).limit(1))) ||
        (await any(tx.select({ id: suppliers.id }).from(suppliers).limit(1)))
      );
    case 'payroll':
      return any(tx.select({ id: payRuns.id }).from(payRuns).limit(1));
    case 'storefront':
      return any(tx.select({ id: storefronts.id }).from(storefronts).limit(1));
    case 'relay':
      return any(
        tx.select({ id: devices.id }).from(devices).where(eq(devices.kind, 'relay')).limit(1),
      );
  }
}

/** The features outside the plan that still have records: HQ shows those pages to look at, not to change. */
export async function keptFeatures(tx: Tx, inPlan: readonly Feature[]): Promise<Feature[]> {
  const kept: Feature[] = [];
  for (const f of FEATURES) if (!inPlan.includes(f) && (await hasFeatureData(tx, f))) kept.push(f);
  return kept;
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
    keptFeatures: await keptFeatures(tx, plan.features),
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
