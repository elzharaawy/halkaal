import { schema } from '@tably/db/sqlite';
import type { OrderMove } from '@tably/domain';
import { checkWaiter, waiterOf, type OrderState } from '@tably/pos-core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { StaffClaims, Venue } from './auth';
import type { RelayDb } from './db';

/*
 * Whose bill it is, on the Relay (docs/phase-10-plan.md, part 2). A change a tablet queued is judged by whose bill it was
 * when it was made, so a handover in between takes nothing away from whoever was serving then.
 */

const { liveOnlineOrders, liveOrderMoves } = schema;

export async function guardWaiter(
  db: RelayDb,
  venue: Venue,
  claims: StaffClaims,
  state: OrderState,
  at: Date,
): Promise<void> {
  if (!venue.snapshot.menu.protectWaiterBills) return;
  const allowed = claims.perms.includes('orders:change_others');
  if (allowed) return;
  const rows = (
    await db
      .select({
        kind: liveOrderMoves.kind,
        at: liveOrderMoves.happenedAt,
        data: liveOrderMoves.data,
      })
      .from(liveOrderMoves)
      .where(
        and(
          eq(liveOrderMoves.orderId, state.id),
          inArray(liveOrderMoves.kind, ['hand_over', 'unlock']),
        ),
      )
      .orderBy(liveOrderMoves.happenedAt, sql`rowid`)
  ).map((r) => ({ ...r, data: r.data as OrderMove }));
  const since = rows.find((r) => r.kind === 'hand_over' && r.at > at)?.data;
  const last = rows
    .filter((r) => r.at <= at && (r.kind === 'hand_over' || r.data.byMembershipId === claims.mid))
    .at(-1);
  const [online] = await db
    .select({ id: liveOnlineOrders.id })
    .from(liveOnlineOrders)
    .where(eq(liveOnlineOrders.orderId, state.id));
  checkWaiter({
    protect: true,
    waiter: since
      ? { membershipId: since.fromMembershipId, name: since.fromName ?? 'Staff' }
      : waiterOf(state),
    online: online !== undefined,
    me: claims.mid,
    allowed,
    unlockedAt: last?.kind === 'unlock' ? last.at : null,
    now: at,
    orderId: state.id,
  });
}

/** Keep what was done; also what a replaced Relay did, so it is known here too. */
export const saveMove = (db: RelayDb, move: OrderMove) =>
  db
    .insert(liveOrderMoves)
    .values({
      id: move.id,
      orderId: move.orderId,
      toOrderId: move.toOrderId,
      kind: move.kind,
      byMembershipId: move.byMembershipId,
      data: move,
      happenedAt: new Date(move.happenedAt),
    })
    .onConflictDoNothing();
