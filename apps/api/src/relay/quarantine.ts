import { schema } from '@tably/db/pg';
import { CHANGED_ELSEWHERE, HELD_BEHIND, type RelayEventEnvelope } from '@tably/domain';
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError } from '../errors';
import { scrubHeldEvent } from '../online/retention';
import { BALANCE_CHECKS_DEFERRED, BALANCE_CHECKS_NOW } from '../ledger/ledger-service';
import { applyEvent, ApplyError, type ApplyContext } from './apply';

const { devices, kitchenTickets, syncQuarantine } = schema;
type QuarantineRow = typeof syncQuarantine.$inferSelect;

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

/** What an event is about: its order or shift, and the other bill when items went from one to another. */
function aggregatesOf(event: { aggregateId: string; payload: unknown }): string[] {
  const p = event.payload as {
    other?: { id?: unknown };
    ticket?: { orderId?: unknown };
  } | null;
  // A ticket waits behind its bill. Its bill never waits behind it: a kitchen tap holds back no money.
  return [event.aggregateId, p?.other?.id, p?.ticket?.orderId].filter(
    (id): id is string => typeof id === 'string',
  );
}

/** Whether anything about these orders or shifts is in open quarantine at the location. */
async function isHeld(tx: Tx, locationId: string, ids: string[]): Promise<boolean> {
  const [row] = await tx
    .select({ id: syncQuarantine.id })
    .from(syncQuarantine)
    .where(
      and(
        eq(syncQuarantine.locationId, locationId),
        or(
          inArray(syncQuarantine.aggregateId, ids),
          inArray(sql`${syncQuarantine.payload}->'other'->>'id'`, ids),
        ),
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
    : (await isHeld(tx, ctx.locationId, aggregatesOf(event)))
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
 * order or shift, and of the bills it was joined with or gave items to, go again as the Relay sent them, each in its own savepoint, until one fails again; that one and the rest
 * stay, with the new reason.
 */
export async function replay(
  tx: Tx,
  ctxFor: (relay: { deviceId: string; locationId: string }) => Promise<ApplyContext>,
  aggregate: { locationId: string; aggregateId: string },
  byName: string,
) {
  const open = await tx
    .select()
    .from(syncQuarantine)
    .where(
      and(eq(syncQuarantine.locationId, aggregate.locationId), eq(syncQuarantine.status, 'open')),
    )
    // Not by when it happened: a tablet that was cut off sends later what it did earlier.
    .orderBy(asc(syncQuarantine.quarantinedAt), asc(syncQuarantine.seq))
    .for('update');
  const about = new Set([aggregate.aggregateId]);
  for (let before = 0; before !== about.size;) {
    before = about.size;
    for (const row of open) {
      const ids = aggregatesOf(row);
      if (ids.some((id) => about.has(id))) for (const id of ids) about.add(id);
    }
  }
  const rows = open.filter((r) => about.has(r.aggregateId));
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

/** What a held event is about, read from what the Relay sent: it may not fit the schemas (that can be why it is held). */
export function aboutOf(payload: unknown): {
  orderNumber: number | null;
  moneyMinor: number | null;
} {
  const at = (from: unknown, key: string): unknown =>
    typeof from === 'object' && from !== null ? (from as Record<string, unknown>)[key] : undefined;
  const number = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
  const money = at(payload, 'payment') ?? at(payload, 'refund') ?? at(payload, 'movement');
  const amount = number(at(money, 'amountMinor'));
  return {
    orderNumber: number(at(at(payload, 'order'), 'orderNumber')),
    moneyMinor: amount === null ? null : amount + (number(at(money, 'tipMinor')) ?? 0),
  };
}

/**
 * Which of these waiting events a manager may close without booking them: those of a Relay that was replaced, or about a bill that
 * went on without them. What a running Relay did and Tably could not book is money that is missing: that is fixed and replayed.
 */
export async function keepable(tx: Tx, rows: readonly QuarantineRow[]): Promise<Set<string>> {
  const open = rows.filter((r) => r.status === 'open');
  if (open.length === 0) return new Set();
  const relays = [...new Set(open.map((r) => r.deviceId))];
  const running = await tx
    .select({ id: devices.id })
    .from(devices)
    .where(and(inArray(devices.id, relays), isNull(devices.revokedAt)));
  const runs = new Set(running.map((d) => d.id));
  const changed = await tx
    .select({ aggregateId: syncQuarantine.aggregateId, deviceId: syncQuarantine.deviceId })
    .from(syncQuarantine)
    .where(
      and(
        inArray(syncQuarantine.deviceId, relays),
        eq(syncQuarantine.status, 'open'),
        eq(syncQuarantine.reasonCode, CHANGED_ELSEWHERE),
      ),
    );
  return new Set(
    open
      .filter(
        (r) =>
          !runs.has(r.deviceId) ||
          changed.some((c) => c.deviceId === r.deviceId && c.aggregateId === r.aggregateId),
      )
      .map((r) => r.id),
  );
}

/**
 * "Keep Tably's version": what this Relay did with a bill or a drawer is closed without being booked, and stays on record with
 * the reason. Then whatever waited behind it is tried again.
 */
export async function keepTablys(
  tx: Tx,
  ctxFor: Parameters<typeof replay>[1],
  row: QuarantineRow,
  byName: string,
  reason: string,
) {
  const now = new Date();
  const close = (ids: string[]) =>
    tx
      .update(syncQuarantine)
      .set({ status: 'replayed', keptReason: reason, resolvedAt: now, resolvedByName: byName })
      .where(inArray(syncQuarantine.id, ids));
  const mine = await tx
    .select()
    .from(syncQuarantine)
    .where(and(eq(syncQuarantine.deviceId, row.deviceId), eq(syncQuarantine.status, 'open')))
    .orderBy(asc(syncQuarantine.seq))
    .for('update');
  const known = new Set(
    (
      await tx
        .select({ id: kitchenTickets.id })
        .from(kitchenTickets)
        .where(eq(kitchenTickets.locationId, row.locationId))
    ).map((t) => t.id),
  );
  // Its own events, and the tickets of what was never booked: nobody cooks from them any more.
  const closed = mine.filter(
    (r) =>
      r.aggregateId === row.aggregateId ||
      (aggregatesOf(r).includes(row.aggregateId) &&
        r.type.startsWith('ticket.') &&
        !known.has(r.aggregateId)),
  );
  await close(closed.map((r) => r.id));
  const rest = await replay(tx, ctxFor, row, byName);
  return { ...rest, kept: closed.length };
}
