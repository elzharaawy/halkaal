import { schema } from '@tably/db/pg';
import {
  HQ_CLOSE_VALID_MS,
  type HqCloseCommand,
  type HqCloseResult,
  type HqCloseView,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, isNull, lt, type SQL } from 'drizzle-orm';
import type { Tx } from '../db';

const { hqShiftCloses } = schema;
export type HqCloseRow = typeof hqShiftCloses.$inferSelect;

/*
 * Closing the drawer of a location that has a Relay (docs/phase-10-plan.md, part 3). The Relay is the only one that changes
 * its drawer, so the cloud writes down what was asked and hands it over in the answer to the Relay's next batch, for five
 * minutes. The Relay closes its own drawer, if it still is as HQ saw it, and its `shift.closed` event is what closes the
 * drawer here and posts its entries, like one closed on the till. The cloud never closes it by itself.
 */

/** Stop asking for what the Relay did not collect or answer in time. */
async function expire(tx: Tx, of: SQL | undefined): Promise<void> {
  await tx
    .update(hqShiftCloses)
    .set({ status: 'expired', endedAt: new Date() })
    .where(
      and(
        of,
        eq(hqShiftCloses.status, 'waiting'),
        lt(hqShiftCloses.createdAt, new Date(Date.now() - HQ_CLOSE_VALID_MS)),
      ),
    );
}

export const expireForShift = (tx: Tx, shiftId: string) =>
  expire(tx, eq(hqShiftCloses.shiftId, shiftId));

/** What the location's Relay is asked to close, for the answer to its batch. */
export async function waitingCloses(tx: Tx, locationId: string): Promise<HqCloseCommand[]> {
  const here = eq(hqShiftCloses.locationId, locationId);
  const waiting = and(here, eq(hqShiftCloses.status, 'waiting'));
  // Most batches find nothing: one look at a partial index.
  const [any] = await tx.select({ id: hqShiftCloses.id }).from(hqShiftCloses).where(waiting);
  if (!any) return [];
  await expire(tx, here);
  const rows = await tx
    .select()
    .from(hqShiftCloses)
    .where(waiting)
    .orderBy(asc(hqShiftCloses.createdAt));
  if (rows.length)
    await tx
      .update(hqShiftCloses)
      .set({ handedAt: new Date() })
      .where(
        and(
          inArray(
            hqShiftCloses.id,
            rows.map((r) => r.id),
          ),
          isNull(hqShiftCloses.handedAt),
        ),
      );
  return rows.map((r) => ({
    id: r.id,
    shiftId: r.shiftId,
    countedMinor: r.countedMinor,
    seen: { expectedMinor: r.seenExpectedMinor, countedMinor: r.seenCountedMinor },
    reason: r.reason,
    by: { membershipId: r.requestedByMembershipId, name: r.requestedByName },
  }));
}

const stillOpen = inArray(hqShiftCloses.status, ['waiting', 'expired']);

/**
 * What the Relay said about those it was given. Only a refusal is written from it: a drawer it closed is `done` with the
 * event that closes the drawer here (`closedByRelay`), never before.
 */
export async function finishCloses(
  tx: Tx,
  locationId: string,
  results: readonly HqCloseResult[],
): Promise<void> {
  for (const r of results)
    if (r.status === 'refused')
      await tx
        .update(hqShiftCloses)
        .set({ status: 'refused', detail: r.detail, endedAt: new Date() })
        .where(
          and(eq(hqShiftCloses.id, r.id), eq(hqShiftCloses.locationId, locationId), stillOpen),
        );
}

/** The Relay's `shift.closed` was one HQ asked for. */
export async function closedByRelay(tx: Tx, shiftId: string, id: string): Promise<void> {
  await tx
    .update(hqShiftCloses)
    .set({ status: 'done', endedAt: new Date() })
    .where(and(eq(hqShiftCloses.id, id), eq(hqShiftCloses.shiftId, shiftId), stillOpen));
}

export function hqCloseView(r: HqCloseRow): HqCloseView {
  const late = r.status === 'waiting' && Date.now() - r.createdAt.getTime() > HQ_CLOSE_VALID_MS;
  return {
    id: r.id,
    shiftId: r.shiftId,
    status: late ? 'expired' : r.status,
    detail: r.detail,
    handedOver: r.handedAt !== null,
    countedMinor: r.countedMinor,
    differenceMinor: r.countedMinor - r.seenExpectedMinor,
    reason: r.reason,
    byName: r.requestedByName,
    createdAt: r.createdAt.toISOString(),
  };
}

/** The latest closing asked for of each of these shifts. */
export async function latestCloses(
  tx: Tx,
  shiftIds: readonly string[],
): Promise<Map<string, HqCloseRow>> {
  if (shiftIds.length === 0) return new Map();
  const rows = await tx
    .selectDistinctOn([hqShiftCloses.shiftId])
    .from(hqShiftCloses)
    .where(inArray(hqShiftCloses.shiftId, [...shiftIds]))
    .orderBy(hqShiftCloses.shiftId, desc(hqShiftCloses.createdAt), desc(hqShiftCloses.id));
  return new Map(rows.map((r) => [r.shiftId, r]));
}

/** Why these closed drawers were closed in HQ, by shift. */
export async function closedInHq(
  tx: Tx,
  shiftIds: readonly string[],
): Promise<Map<string, string>> {
  if (shiftIds.length === 0) return new Map();
  const rows = await tx
    .select({ shiftId: hqShiftCloses.shiftId, reason: hqShiftCloses.reason })
    .from(hqShiftCloses)
    .where(and(inArray(hqShiftCloses.shiftId, [...shiftIds]), eq(hqShiftCloses.status, 'done')));
  return new Map(rows.map((r) => [r.shiftId, r.reason]));
}
