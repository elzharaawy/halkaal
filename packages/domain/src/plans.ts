import { z } from 'zod';

/**
 * Plans and entitlements (docs/phase-7-plan.md §3, §14.5, §14.6). What an organisation pays Tably for and what that
 * allows. Prices live in the global `plans` table (editable by Tably's operator, placeholders until set); the rules
 * here only decide access from a subscription's status and dates.
 */

export const PLAN_KEYS = ['core', 'pro'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

/** Features a plan may include; everything not listed (POS, KDS, menu, reports, finance) is in every plan. */
export const FEATURES = ['relay', 'inventory', 'payroll', 'storefront'] as const;
export type Feature = (typeof FEATURES)[number];

export const FEATURE_LABELS: Record<Feature, string> = {
  relay: 'Relay (offline at the venue)',
  inventory: 'Inventory and purchasing',
  payroll: 'Staff pay runs and payroll',
  storefront: 'Online storefront (pickup)',
};

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'cancelled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Every organisation starts on a trial of Pro, without a card. */
export const TRIAL_PLAN: PlanKey = 'pro';
export const TRIAL_DAYS = 30;
/** Days of banners and e-mails after a missed payment (or the end of a trial) before HQ becomes read-only. */
export const GRACE_DAYS = 14;
/** The price a plan is seeded with until Tably's operator sets a real one: obviously not a real price. */
export const PLACEHOLDER_PRICE_MINOR = 99_999;

const DAY_MS = 86_400_000;

/** `full`: everything the plan allows. `grace`: the same, with a banner. `read_only`: HQ changes refused (§14.6). */
export type Access = 'full' | 'grace' | 'read_only';

export interface SubscriptionState {
  planKey: PlanKey;
  status: SubscriptionStatus;
  trialEndsAt: Date | null;
  /** When a payment first failed; null unless past due. */
  pastDueSince: Date | null;
  /**
   * A plan kept by hand by Tably's operator (plan §0): paid up to this time. Past it, an active plan is treated as past
   * due from then (grace, then read-only) until the operator extends it. Null or absent for processor-billed plans.
   */
  paidUntil?: Date | null;
}

/** Processor name of a plan Tably's operator keeps by hand (`subscription:manual`). */
export const MANUAL_PROCESSOR = 'manual';

export interface PlanRules {
  key: PlanKey;
  features: readonly Feature[];
  /** Venue locations allowed (head offices do not count); null = no limit. */
  maxLocations: number | null;
}

/** When the grace (banner) period ends, if the subscription is in one or heading for read-only. */
export function graceEndsAt(sub: SubscriptionState): Date | null {
  if (sub.status === 'active' && sub.paidUntil)
    return new Date(sub.paidUntil.getTime() + GRACE_DAYS * DAY_MS);
  if (sub.status === 'past_due') {
    const since = sub.pastDueSince ?? sub.trialEndsAt;
    return since ? new Date(since.getTime() + GRACE_DAYS * DAY_MS) : null;
  }
  if (sub.status === 'trialing' && sub.trialEndsAt)
    return new Date(sub.trialEndsAt.getTime() + GRACE_DAYS * DAY_MS);
  return null;
}

/** Whether HQ works fully, with a banner, or read-only at `now`. */
export function accessOf(sub: SubscriptionState, now: Date): Access {
  switch (sub.status) {
    case 'active': {
      // Kept by hand and not extended in time: like a missed payment from the paid-until date.
      if (!sub.paidUntil || now < sub.paidUntil) return 'full';
      return now < graceEndsAt(sub)! ? 'grace' : 'read_only';
    }
    case 'cancelled':
      return 'read_only';
    case 'trialing': {
      if (!sub.trialEndsAt || now < sub.trialEndsAt) return 'full';
      // A trial that ended without a paid plan is treated like a missed payment from the trial's end.
      return now < graceEndsAt(sub)! ? 'grace' : 'read_only';
    }
    case 'past_due': {
      const end = graceEndsAt(sub);
      return end && now >= end ? 'read_only' : 'grace';
    }
  }
}

/** Does the subscription allow this feature now? Read-only allows none of the extras. */
export function entitled(
  sub: SubscriptionState,
  plan: PlanRules,
  feature: Feature,
  now: Date,
): boolean {
  return plan.features.includes(feature) && accessOf(sub, now) !== 'read_only';
}

/** Days left in a trial (rounded up), 0 once it has ended; null when not trialing. */
export function trialDaysLeft(sub: SubscriptionState, now: Date): number | null {
  if (sub.status !== 'trialing' || !sub.trialEndsAt) return null;
  return Math.max(0, Math.ceil((sub.trialEndsAt.getTime() - now.getTime()) / DAY_MS));
}

export const planKeySchema = z.enum(PLAN_KEYS);

export const planSchema = z.object({
  key: planKeySchema,
  name: z.string(),
  description: z.string(),
  /** Per venue location per month, before any tax the processor adds. */
  priceMinor: z.number().int(),
  /** True until Tably's operator sets a real price: shown as "Price not set"; going live is blocked. */
  priceIsPlaceholder: z.boolean(),
  features: z.array(z.enum(FEATURES)),
  maxLocations: z.number().int().nullable(),
});
export type Plan = z.infer<typeof planSchema>;

export const subscriptionViewSchema = z.object({
  plan: planSchema,
  status: z.enum(SUBSCRIPTION_STATUSES),
  access: z.enum(['full', 'grace', 'read_only']),
  trialEndsAt: z.string().nullable(),
  trialDaysLeft: z.number().int().nullable(),
  pastDueSince: z.string().nullable(),
  graceEndsAt: z.string().nullable(),
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** Venue locations in use (head offices do not count). */
  locationsUsed: z.number().int(),
  /** Venue locations allowed: the plan's limit unless Tably's operator set one for this organisation; null = none. */
  locationLimit: z.number().int().nullable(),
  /** Features outside the plan that still have records from before: HQ shows them to view and export, not to change. */
  keptFeatures: z.array(z.enum(FEATURES)),
  /**
   * Which processor bills it (`fake` outside production), or null when Tably runs without one (plan §0): then HQ hides
   * the card buttons and shows `billingContact`. And whether there is a card on file there.
   */
  processor: z.string().nullable(),
  /** How to reach Tably to pay, when there is no processor (`BILLING_CONTACT`); null = a generic line. */
  billingContact: z.string().nullable(),
  /** The plan is kept by hand by Tably's operator; `currentPeriodEnd` is when it is paid until. */
  manual: z.boolean(),
  hasBillingAccount: z.boolean(),
  /** Stripe runs in test mode only this phase (§14.2): no real card is charged. */
  testMode: z.boolean(),
  /** Every plan, for the comparison on the plan page. */
  plans: z.array(planSchema),
});
export type SubscriptionView = z.infer<typeof subscriptionViewSchema>;

export const checkoutRequestSchema = z.object({ planKey: planKeySchema });
export const redirectSchema = z.object({ url: z.string().url() });

export const billingInvoiceSchema = z.object({
  id: z.string(),
  date: z.string(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  amountMinor: z.number().int(),
  status: z.enum(['draft', 'open', 'paid', 'void', 'uncollectible']),
  /** The processor's PDF, when it has one. */
  pdfUrl: z.string().nullable(),
});
export type BillingInvoice = z.infer<typeof billingInvoiceSchema>;
