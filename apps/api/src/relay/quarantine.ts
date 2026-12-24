import { schema } from '@tably/db/pg';
import { HELD_BEHIND, type RelayEventEnvelope } from '@tably/domain';
import { and, asc, count, eq } from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError } from '../errors';
import { scrubHeldEvent } from '../online/retention';
import { BALANCE_CHECKS_DEFERRED, BALANCE_CHECKS_NOW } from '../ledger/ledger-service';
import { applyEvent, ApplyError, type ApplyContext } from './apply';

const { syncQuarantine } = schema;

export interface Reason {
  code: string;
  message: string;
}

/** A short reason for HQ: our own codes as they are, a database error by its real message (Drizzle wraps it). */
export function reasonOf(error: unknown): Reason {
  if (error instanceof ApplyError || error instanceof AppError)
    return { code: error.code, message: error.message };
  let e = error as { message?: string; cause?: unknown } | undefined;
  while (e?.cause && typeof e.cause === 'object') e = e.cause as typeof e;
  return { code: 'APPLY_FAILED', message: (e?.message ?? String(error)).slice(0, 500) };
}

/**
 * Apply one event in a savepoint, so a failure undoes only that event. Deferred checks (the journal balance
 * trigger) run before the savepoint ends, or a bad entry would only fail at commit and take the batch with it.
 */
async function tryApply(
  tx: Tx,
  ctx: ApplyContext,
  event: RelayEventEnvelope,
): Promise<Reason | null> {
  try {
    await tx.transaction(async (sp) => {
      await applyEvent(sp, ctx, event);
      await sp.execute(BALANCE_CHECKS_NOW);
    });
    return null;
  } catch (error) {
    return reasonOf(error);
  } finally {
    // The balance checks are INITIALLY DEFERRED: put them back for the next event.
    await tx.execute(BALANCE_CHECKS_DEFERRED);
  }
}

/** The open quarantine of this order or shift at the location, if any. */
async function isHeld(tx: Tx, locationId: string, aggregateId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: syncQuarantine.id })
    .from(syncQuarantine)
    .where(
      and(
        eq(syncQuarantine.locationId, locationId),
        eq(syncQuarantine.aggregateId, aggregateId),
        eq(syncQuarantine.status, 'open'),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Apply an event, or set it aside (plan §8.6): when it cannot be applied, or an earlier event of the same order
 * or shift is already set aside (applying it would build on a state the cloud does not have). Either way it is
 * done with, so the stream moves on.
 */
export async function applyOrQuarantine(
  tx: Tx,
  ctx: ApplyContext,
  event: RelayEventEnvelope,
  /** Hold it without trying (a replaced Relay's event from after its revocation). */
  refuse: Reason | null = null,
): Promise<Reason | null> {
  const reason = refuse
    ? refuse
    : (await isHeld(tx, ctx.locationId, event.aggregateId))
      ? {
          code: HELD_BEHIND,
          message: 'An earlier event of the same order or shift is in quarantine',
        }
      : await tryApply(tx, ctx, event);
  if (reason)
    await tx.insert(syncQuarantine).values({
      orgId: ctx.orgId,
      locationId: ctx.locationId,
      deviceId: ctx.deviceId,
      seq: event.seq,
      type: event.type,
      aggregateId: event.aggregateId,
      occurredAt: new Date(event.occurredAt),
      payload: event.payload,
      reasonCode: reason.code,
      reason: reason.message,
    });
  // Held after its online order's guest details were removed (90 days): it keeps none either.
  if (reason) await scrubHeldEvent(tx, event.payload);
  return reason;
}

/** Events of this Relay still in quarantine. */
export async function heldCount(tx: Tx, deviceId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(syncQuarantine)
    .where(and(eq(syncQuarantine.deviceId, deviceId), eq(syncQuarantine.status, 'open')));
  return row?.n ?? 0;
}

/**
 * Replay a quarantined event once its cause is fixed (say an account added to the chart): the open events of its
 * order or shift go again oldest first, each in its own savepoint, until one fails again; that one and the rest
 * stay, with the new reason.
 */
export async function replay(
  tx: Tx,
  ctxFor: (relay: { deviceId: string; locationId: string }) => Promise<ApplyContext>,
  aggregate: { locationId: string; aggregateId: string },
  byName: string,
) {
  const rows = await tx
    .select()
    .from(syncQuarantine)
    .where(
      and(
        eq(syncQuarantine.locationId, aggregate.locationId),
        eq(syncQuarantine.aggregateId, aggregate.aggregateId),
        eq(syncQuarantine.status, 'open'),
      ),
    )
    .orderBy(asc(syncQuarantine.occurredAt), asc(syncQuarantine.seq))
    .for('update');
  let replayed = 0;
  for (const [i, row] of rows.entries()) {
    const ctx = await ctxFor(row);
    const reason = await tryApply(tx, ctx, {
      seq: row.seq,
      type: row.type,
      aggregateId: row.aggregateId,
      occurredAt: row.occurredAt.toISOString(),
      payload: row.payload,
    });
    const now = new Date();
    if (reason) {
      await tx
        .update(syncQuarantine)
        .set({ reasonCode: reason.code, reason: reason.message, lastTriedAt: now })
        .where(eq(syncQuarantine.id, row.id));
      return { replayed, stillHeld: rows.length - i, error: reason };
    }
    await tx
      .update(syncQuarantine)
      .set({
        status: 'replayed',
        lastTriedAt: now,
        resolvedAt: now,
        resolvedByName: byName,
        // The customer is in the cloud now: their details live there only, where they can be deleted.
        ...(row.type === 'customer.added'
          ? { payload: { ...row.payload, customer: { id: row.aggregateId } } }
          : {}),
      })
      .where(eq(syncQuarantine.id, row.id));
    replayed += 1;
  }
  return { replayed, stillHeld: 0, error: null };
}
