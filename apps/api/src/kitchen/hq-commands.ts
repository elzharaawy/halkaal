import { schema } from '@tably/db/pg';
import {
  HQ_KITCHEN_RELAY_VERSION,
  HQ_KITCHEN_VALID_MS,
  HQ_KITCHEN_WATCH_MS,
  newId,
  type HqKitchenAsked,
  type HqKitchenCommand,
  type HqKitchenResult,
} from '@tably/domain';
import { and, asc, desc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { venueLink } from '../relay/link';
import { relayAges } from '../relay/older';

const { devices, hqKitchenCommands, relayStreams } = schema;
type Row = typeof hqKitchenCommands.$inferSelect;

/*
 * Taps in HQ's kitchen pages at a location with a Relay. The Relay is the only one that changes its tickets, so the cloud
 * writes down what was tapped and hands it over in the answer to the Relay's next batch, for a minute. The Relay does it on
 * its own ticket, if that still is as HQ saw it, and its event is what changes the ticket here.
 */

/** Ended ones are kept this long, for the page to say what became of them. */
const KEEP_MS = 24 * 60 * 60_000;
/** Written at most this often: every open page reads the board each few seconds. */
const WATCH_EVERY_MS = 8_000;

const waitingAt = (locationId: string) =>
  and(eq(hqKitchenCommands.locationId, locationId), eq(hqKitchenCommands.status, 'waiting'));

/** Stop asking for what the Relay did not answer in time. */
async function expire(tx: Tx, locationId: string): Promise<void> {
  await tx
    .update(hqKitchenCommands)
    .set({ status: 'expired', endedAt: new Date() })
    .where(
      and(
        waitingAt(locationId),
        lt(hqKitchenCommands.createdAt, new Date(Date.now() - HQ_KITCHEN_VALID_MS)),
      ),
    );
}

const asked = (r: Row): HqKitchenAsked => ({
  id: r.id,
  action: r.action,
  ticketId: r.ticketId,
  status:
    r.status === 'waiting' && Date.now() - r.createdAt.getTime() > HQ_KITCHEN_VALID_MS
      ? 'expired'
      : r.status,
  detail: r.detail,
  createdAt: r.createdAt.toISOString(),
});

/** Whether the Relay here is too old to be asked. */
export const relayTooOld = async (tx: Tx, locationId: string): Promise<boolean> =>
  (await relayAges(tx, [locationId], HQ_KITCHEN_RELAY_VERSION)).get(locationId)?.older ?? false;

/** Ask the location's Relay. It must be there to answer, and new enough to understand. */
export async function askRelay(
  tx: Tx,
  place: { orgId: string; businessId: string; locationId: string },
  command: Omit<HqKitchenCommand, 'id'>,
): Promise<HqKitchenAsked> {
  const { locationId } = place;
  if ((await venueLink(tx, locationId)) === 'relay_offline')
    throw conflict(
      'The Relay at this location cannot be reached. Use the kitchen screen, or try again when it is back.',
      'RELAY_OFFLINE',
    );
  if (await relayTooOld(tx, locationId))
    throw conflict(
      `The Relay at this location is too old for this: it needs ${HQ_KITCHEN_RELAY_VERSION}. Use the kitchen screen.`,
      'RELAY_TOO_OLD',
    );
  await expire(tx, locationId);
  await tx
    .delete(hqKitchenCommands)
    .where(
      and(
        eq(hqKitchenCommands.locationId, locationId),
        lt(hqKitchenCommands.endedAt, new Date(Date.now() - KEEP_MS)),
      ),
    );
  // One tap at a time on a ticket: two people who tap the same button ask once.
  const [row] = await tx
    .insert(hqKitchenCommands)
    .values({
      ...place,
      id: newId(),
      action: command.action,
      ticketId: command.ticketId,
      steps: command.steps,
      requestedByMembershipId: command.by.membershipId,
      requestedByName: command.by.name,
    })
    .onConflictDoNothing()
    .returning();
  if (!row)
    throw conflict('This is on its way to the kitchen already. Wait for the answer.', 'ASKED');
  return asked(row);
}

/** What the location's Relay is asked to do, for the answer to its batch. */
export async function waitingForRelay(tx: Tx, locationId: string): Promise<HqKitchenCommand[]> {
  // Most batches find nothing.
  const [any] = await tx
    .select({ id: hqKitchenCommands.id })
    .from(hqKitchenCommands)
    .where(waitingAt(locationId))
    .limit(1);
  if (!any) return [];
  await expire(tx, locationId);
  const rows = await tx
    .select()
    .from(hqKitchenCommands)
    .where(waitingAt(locationId))
    .orderBy(asc(hqKitchenCommands.createdAt), asc(hqKitchenCommands.id))
    .limit(200);
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    ticketId: r.ticketId,
    steps: r.steps,
    by: { membershipId: r.requestedByMembershipId, name: r.requestedByName },
  }));
}

/** What the Relay said about those it was given; an answer after the minute was up still counts. */
export async function finishedByRelay(
  tx: Tx,
  locationId: string,
  results: readonly HqKitchenResult[],
): Promise<void> {
  for (const r of results)
    await tx
      .update(hqKitchenCommands)
      .set({ status: r.status, detail: r.detail, endedAt: new Date() })
      .where(
        and(
          eq(hqKitchenCommands.id, r.id),
          eq(hqKitchenCommands.locationId, locationId),
          inArray(hqKitchenCommands.status, ['waiting', 'expired']),
        ),
      );
}

/** The latest tap of each ticket (and the latest recall) of the last minutes, if it waits or was not done. */
export async function latestAsked(tx: Tx, locationId: string): Promise<HqKitchenAsked[]> {
  const rows = await tx
    .selectDistinctOn([hqKitchenCommands.ticketId])
    .from(hqKitchenCommands)
    .where(
      and(
        eq(hqKitchenCommands.locationId, locationId),
        // Not for ever: what went wrong before the last few minutes is over.
        gt(hqKitchenCommands.createdAt, new Date(Date.now() - 3 * HQ_KITCHEN_VALID_MS)),
      ),
    )
    .orderBy(
      hqKitchenCommands.ticketId,
      desc(hqKitchenCommands.createdAt),
      desc(hqKitchenCommands.id),
    );
  return rows.map(asked).filter((a) => a.status !== 'done');
}

/** Somebody looks at the board: the Relay is asked to sync more often for as long as they do. */
export async function noteWatching(tx: Tx, locationId: string): Promise<void> {
  const [stream] = await tx
    .select({ deviceId: relayStreams.deviceId })
    .from(relayStreams)
    .innerJoin(devices, eq(devices.id, relayStreams.deviceId))
    .where(
      and(
        eq(relayStreams.locationId, locationId),
        isNull(devices.revokedAt),
        or(
          isNull(relayStreams.kitchenWatchedAt),
          lt(relayStreams.kitchenWatchedAt, new Date(Date.now() - WATCH_EVERY_MS)),
        ),
      ),
    )
    // A batch being applied holds the row: never wait for it, the next read says it again.
    .for('update', { of: relayStreams, skipLocked: true });
  if (stream)
    await tx
      .update(relayStreams)
      .set({ kitchenWatchedAt: new Date() })
      .where(eq(relayStreams.deviceId, stream.deviceId));
}

export const isWatched = (at: Date | null): boolean =>
  at !== null && Date.now() - at.getTime() < HQ_KITCHEN_WATCH_MS;
