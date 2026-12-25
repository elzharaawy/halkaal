import { schema } from '@tably/db/pg';
import { type SubscriptionStatus } from '@tably/domain';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { withTenant, type Db } from '../db';
import type { Mailer } from '../mail';
import type { PaymentProcessor, ProcessorEvent } from './processor';

const { subscriptions, processorEvents, memberships, roles, users, organisations } = schema;

export type EventOutcome =
  | 'applied'
  | 'unchanged'
  | 'duplicate'
  | 'ignored'
  | 'unknown_subscription'
  | 'no_organisation'
  | 'customer_mismatch'
  | 'superseded';

export interface BillingDeps {
  db: Db;
  processor: PaymentProcessor;
  mailer: Mailer;
  hqUrl: string;
  log?: FastifyBaseLogger;
}

/**
 * A verified webhook (phase 7 slice 2). Webhooks are the only source of truth, but an event only says *that* something
 * changed: the subscription is read back from the processor and written as it is now, so events that come twice, late
 * or out of order cannot move it backwards. Each event id is recorded once (`processor_events`, insert-only).
 */
export async function applyProcessorEvent(
  deps: BillingDeps,
  event: ProcessorEvent,
  now = new Date(),
): Promise<EventOutcome> {
  const { db, processor } = deps;
  const [seen] = await db
    .select({ id: processorEvents.eventId })
    .from(processorEvents)
    .where(eq(processorEvents.eventId, event.id));
  if (seen) return 'duplicate';

  let orgId: string | null = null;
  const outcome = await (async (): Promise<EventOutcome> => {
    if (!event.subscriptionId) return 'ignored';
    const sub = await processor.getSubscription(event.subscriptionId);
    if (!sub) return 'unknown_subscription';
    if (!sub.orgId) return 'no_organisation';
    orgId = sub.orgId;
    const orgOf = sub.orgId;
    const [org] = await withTenant(db, orgOf, (tx) =>
      tx
        .select({ id: organisations.id, name: organisations.name })
        .from(organisations)
        .where(eq(organisations.id, orgOf)),
    );
    if (!org) return 'no_organisation';
    if (sub.status === 'incomplete') return 'ignored';
    const status: SubscriptionStatus = sub.status;

    const change = await withTenant(db, org.id, async (tx) => {
      const [row] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.orgId, org.id))
        .for('update');
      if (!row) return { outcome: 'no_organisation' as const };
      if (
        row.processor === processor.name &&
        row.processorCustomerId &&
        row.processorCustomerId !== sub.customerId
      )
        return { outcome: 'customer_mismatch' as const };
      // After a plan change the old subscription is cancelled: that must not cancel the organisation.
      const current = row.processor === processor.name ? row.processorSubscriptionId : null;
      if (current && current !== sub.id && !(status === 'trialing' || status === 'active'))
        return { outcome: 'superseded' as const };
      const next = {
        planKey: sub.planKey ?? row.planKey,
        status,
        trialEndsAt:
          status === 'trialing'
            ? sub.trialEndsAt
            : row.status === 'trialing'
              ? null
              : row.trialEndsAt,
        pastDueSince:
          status === 'past_due'
            ? row.status === 'past_due' && row.pastDueSince
              ? row.pastDueSince
              : now
            : null,
        currentPeriodEnd: sub.currentPeriodEnd,
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
        processor: processor.name,
        processorCustomerId: sub.customerId,
        processorSubscriptionId: sub.id,
      };
      const same =
        row.planKey === next.planKey &&
        row.status === next.status &&
        row.processorSubscriptionId === next.processorSubscriptionId &&
        row.cancelAtPeriodEnd === next.cancelAtPeriodEnd &&
        (row.currentPeriodEnd?.getTime() ?? null) === (next.currentPeriodEnd?.getTime() ?? null) &&
        (row.trialEndsAt?.getTime() ?? null) === (next.trialEndsAt?.getTime() ?? null);
      if (same) return { outcome: 'unchanged' as const };
      await tx
        .update(subscriptions)
        .set({ ...next, updatedAt: now })
        .where(eq(subscriptions.orgId, org.id));
      const owners =
        status !== row.status && (status === 'past_due' || status === 'cancelled')
          ? await tx
              .select({ email: users.email })
              .from(memberships)
              .innerJoin(roles, eq(roles.id, memberships.roleId))
              .innerJoin(users, eq(users.id, memberships.userId))
              .where(
                and(
                  eq(memberships.orgId, org.id),
                  eq(roles.key, 'owner'),
                  isNull(memberships.deactivatedAt),
                ),
              )
          : [];
      return { outcome: 'applied' as const, owners, status };
    });
    if (change.outcome === 'applied' && 'owners' in change)
      await tellOwners(deps, org.name, change.status, change.owners, event.id);
    return change.outcome;
  })();

  await db
    .insert(processorEvents)
    .values({ eventId: event.id, processor: processor.name, type: event.type, orgId, outcome })
    .onConflictDoNothing();
  deps.log?.info({ event: event.id, type: event.type, outcome }, 'processor event');
  return outcome;
}

async function tellOwners(
  deps: BillingDeps,
  organisation: string,
  status: SubscriptionStatus,
  owners: { email: string | null }[],
  eventId: string,
) {
  const link = `${deps.hqUrl}/settings/plan`;
  const message =
    status === 'past_due'
      ? {
          subject: 'Your Tably payment did not go through',
          text: `The last payment for ${organisation}'s Tably plan failed. Your venues keep working; HQ becomes read-only after 14 days unless the bill is paid.\n\nPay the bill: ${link}\n`,
        }
      : {
          subject: 'Your Tably subscription has ended',
          text: `${organisation}'s Tably subscription was cancelled. HQ is read-only: nothing is deleted, you can still export your data, and choosing a plan again unlocks it.\n\n${link}\n`,
        };
  for (const { email } of owners) {
    if (!email) continue;
    try {
      await deps.mailer.send({ to: email, ...message, idempotencyKey: `${eventId}:${email}` });
    } catch (error) {
      deps.log?.warn({ err: error }, 'could not e-mail an owner about the subscription');
    }
  }
}
