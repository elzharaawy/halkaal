import { schema } from '@tably/db/pg';
import { newId, type OrderMove } from '@tably/domain';
import { checkWaiter, moveExists, waiterOf, type MoveState } from '@tably/pos-core';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import type { Tx } from '../db';

/*
 * What moving tables, joining bills, moving items and handing over share in the cloud (docs/phase-10-plan.md, part 2): the
 * record of each, whether it was done already, and whose bill it is. Locks: the table, then the bills by id, then tickets.
 */

const { locations, memberships, onlineOrders, orderMoves, payments, users } = schema;
export type OrderRow = typeof schema.orders.$inferSelect;

/** Somebody's name, by their membership. */
export async function memberName(tx: Tx, membershipId: string): Promise<string> {
  const [row] = await tx
    .select({ name: users.displayName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.id, membershipId));
  return row?.name ?? 'Staff';
}

const onlineAmong = async (tx: Tx, orderIds: string[]): Promise<Set<string>> => {
  const rows = await tx
    .select({ a: onlineOrders.orderId, b: onlineOrders.relayOrderId })
    .from(onlineOrders)
    .where(
      or(inArray(onlineOrders.orderId, orderIds), inArray(onlineOrders.relayOrderId, orderIds)),
    );
  return new Set(rows.flatMap((r) => [r.a, r.b]).filter((id): id is string => id !== null));
};

/** What the rules look at on these bills (`checkTakesItems`). */
export async function moveStates(tx: Tx, rows: readonly OrderRow[]): Promise<MoveState[]> {
  const ids = rows.map((r) => r.id);
  const paid = await tx
    .select({ id: payments.orderId })
    .from(payments)
    .where(inArray(payments.orderId, ids));
  const online = await onlineAmong(tx, ids);
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    orderNumber: r.orderNumber,
    hasPayments: paid.some((p) => p.id === r.id),
    online: online.has(r.id),
    splitAt: r.splitAt?.toISOString() ?? null,
    mergedInto: r.mergedInto,
  }));
}

/** Where the location protects bills: only their waiter, `orders:change_others`, or a PIN of the last 15 minutes. */
export async function guardWaiter(tx: Tx, c: AccessClaims, row: OrderRow): Promise<void> {
  const allowed = c.perms.includes('orders:change_others');
  const waiter = waiterOf(row);
  if (allowed || waiter.membershipId === c.mid) return;
  const [loc] = await tx
    .select({ protect: locations.protectWaiterBills })
    .from(locations)
    .where(eq(locations.id, row.locationId));
  if (!loc?.protect) return;
  // A handover ends what a PIN opened.
  const [last] = await tx
    .select({ kind: orderMoves.kind, at: orderMoves.happenedAt })
    .from(orderMoves)
    .where(
      and(
        eq(orderMoves.orderId, row.id),
        or(
          eq(orderMoves.kind, 'hand_over'),
          and(eq(orderMoves.kind, 'unlock'), eq(orderMoves.byMembershipId, c.mid)),
        ),
      ),
    )
    .orderBy(desc(orderMoves.happenedAt), desc(orderMoves.createdAt))
    .limit(1);
  checkWaiter({
    protect: true,
    waiter,
    online: (await onlineAmong(tx, [row.id])).size > 0,
    me: c.mid,
    allowed,
    unlockedAt: last?.kind === 'unlock' ? last.at : null,
    now: new Date(),
    orderId: row.id,
  });
}

/** The record of this action when it was done already; 409 when the id was used for another. */
export async function doneBefore(tx: Tx, id: string | undefined, content: string) {
  if (!id) return null;
  const [row] = await tx.select().from(orderMoves).where(eq(orderMoves.id, id));
  if (!row) return null;
  if (row.content !== content) throw moveExists();
  return row;
}

/** Keep what was done; everything left out is nothing. */
export async function recordMove(
  tx: Tx,
  row: Pick<OrderRow, 'id' | 'orgId' | 'locationId' | 'orderNumber'>,
  by: { membershipId: string | null; name: string; deviceId: string | null },
  move: Partial<Omit<OrderMove, 'orderId' | 'orderNumber' | 'byMembershipId' | 'byName'>> &
    Pick<OrderMove, 'kind' | 'content'>,
): Promise<void> {
  const { happenedAt, ...rest } = move;
  await tx.insert(orderMoves).values({
    ...rest,
    id: move.id ?? newId(),
    orgId: row.orgId,
    locationId: row.locationId,
    orderId: row.id,
    orderNumber: row.orderNumber,
    byMembershipId: by.membershipId,
    byName: by.name,
    deviceId: by.deviceId,
    happenedAt: happenedAt ? new Date(happenedAt) : new Date(),
  });
}
