import { schema, type SubscriptionSnapshot } from '@tably/db/pg';
import { MANUAL_PROCESSOR, PLAN_KEYS } from '@tably/domain';
import { eq, or } from 'drizzle-orm';
import { withTenant, type Db } from '../db';

const { subscriptions, subscriptionChanges, organisations, plans } = schema;

export const MANUAL_ACTIONS = ['activate', 'extend', 'cancel'] as const;
export type ManualAction = (typeof MANUAL_ACTIONS)[number];

export interface ManualChangeInput {
  /** The organisation's id or slug. */
  org: string;
  action: ManualAction;
  /** `activate` only: the plan. */
  planKey?: string;
  /** `activate` and `extend`: paid until the end of this day (UTC), YYYY-MM-DD. */
  until?: string;
  /** Who made the change, as they give their name. */
  by: string;
  reason: string;
  /** The operating-system account that ran the command. */
  osUser: string;
  now?: Date;
}

export interface ManualChangeResult {
  orgId: string;
  orgName: string;
  action: ManualAction;
  before: SubscriptionSnapshot;
  after: SubscriptionSnapshot;
  applied: boolean;
}

export class ManualChangeError extends Error {}

type Row = typeof subscriptions.$inferSelect;
const snapshot = (r: Row): SubscriptionSnapshot => ({
  planKey: r.planKey,
  status: r.status,
  trialEndsAt: r.trialEndsAt?.toISOString() ?? null,
  pastDueSince: r.pastDueSince?.toISOString() ?? null,
  currentPeriodEnd: r.currentPeriodEnd?.toISOString() ?? null,
  cancelAtPeriodEnd: r.cancelAtPeriodEnd,
  processor: r.processor,
});

/** The end of a UTC day given as YYYY-MM-DD; null when it is not a real date. */
export function endOfDay(date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const at = new Date(`${date}T23:59:59.999Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date ? null : at;
}

/**
 * Activate, extend or cancel an organisation's plan by hand (plan §0: no payment processor for now), as Tably's
 * operator, with the schema owner's connection. Every change is recorded in `subscription_changes` (insert-only) with
 * the subscription before and after, who, when and why. With `apply: false` nothing is written (a dry run).
 */
export async function manualChange(
  db: Db,
  input: ManualChangeInput,
  { apply }: { apply: boolean },
): Promise<ManualChangeResult> {
  const now = input.now ?? new Date();
  const by = input.by.trim();
  const reason = input.reason.trim();
  if (!by) throw new ManualChangeError('Say who is making the change (--by "Your Name")');
  if (!reason) throw new ManualChangeError('Say why (--reason "...")');
  if (by.length > 120 || reason.length > 500)
    throw new ManualChangeError('Keep --by under 120 and --reason under 500 characters');
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.org);
  const [org] = await db
    .select({ id: organisations.id, name: organisations.name })
    .from(organisations)
    .where(
      isUuid
        ? or(eq(organisations.id, input.org), eq(organisations.slug, input.org))
        : eq(organisations.slug, input.org),
    );
  if (!org) throw new ManualChangeError(`No organisation "${input.org}"`);

  return withTenant(db, org.id, async (tx) => {
    const [row] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.orgId, org.id))
      .for('update');
    if (!row) throw new ManualChangeError(`${org.name} has no subscription row`);
    const until = input.until === undefined ? undefined : endOfDay(input.until);
    if (until === null) throw new ManualChangeError(`"${input.until}" is not a date (YYYY-MM-DD)`);
    let change: Partial<Row>;
    switch (input.action) {
      case 'activate': {
        const key = input.planKey;
        if (!key || !(PLAN_KEYS as readonly string[]).includes(key))
          throw new ManualChangeError(`Choose a plan with --plan (${PLAN_KEYS.join(', ')})`);
        const [plan] = await tx.select({ key: plans.key }).from(plans).where(eq(plans.key, key));
        if (!plan) throw new ManualChangeError(`No plan "${key}"`);
        if (!until || until <= now)
          throw new ManualChangeError(
            'Say until when it is paid with --until YYYY-MM-DD (a future day)',
          );
        change = {
          planKey: key,
          status: 'active',
          pastDueSince: null,
          currentPeriodEnd: until,
          cancelAtPeriodEnd: false,
          processor: MANUAL_PROCESSOR,
          processorCustomerId: null,
          processorSubscriptionId: null,
        };
        break;
      }
      case 'extend': {
        if (row.processor !== MANUAL_PROCESSOR || row.status === 'cancelled')
          throw new ManualChangeError(
            `${org.name}'s plan is not kept by hand (or is cancelled): use activate`,
          );
        if (!until || (row.currentPeriodEnd && until <= row.currentPeriodEnd) || until <= now)
          throw new ManualChangeError(
            `--until must be after the current paid-until date (${row.currentPeriodEnd?.toISOString().slice(0, 10) ?? 'none'}) and in the future`,
          );
        change = { status: 'active', pastDueSince: null, currentPeriodEnd: until };
        break;
      }
      case 'cancel': {
        if (row.status === 'cancelled')
          throw new ManualChangeError(`${org.name} is cancelled already`);
        if (input.planKey || input.until)
          throw new ManualChangeError('cancel takes no --plan or --until');
        change = { status: 'cancelled', cancelAtPeriodEnd: false };
        break;
      }
    }
    const after = snapshot({ ...row, ...change });
    const result = {
      orgId: org.id,
      orgName: org.name,
      action: input.action,
      before: snapshot(row),
      after,
      applied: apply,
    };
    if (!apply) return result;
    await tx
      .update(subscriptions)
      .set({ ...change, updatedAt: now })
      .where(eq(subscriptions.orgId, org.id));
    await tx.insert(subscriptionChanges).values({
      orgId: org.id,
      action: input.action,
      before: result.before,
      after,
      changedBy: by,
      osUser: input.osUser,
      reason,
      createdAt: now,
    });
    return result;
  });
}
