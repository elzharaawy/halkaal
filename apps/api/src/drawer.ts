import { schema } from '@tably/db/pg';
import { and, eq } from 'drizzle-orm';
import { conflict } from './authz';
import type { Tx } from './db';
import { assertNotRelayOwned } from './relay/owned';
import { drawerCounted } from './routes/orders';
import { drawerCash } from './routes/shifts';

const { cashMovements, shifts } = schema;

/**
 * Cash HQ pays out of a location's open drawer (a supplier's bill, a person's tips): a paid-out its count sees. The
 * caller posts the entry, which replaces the paid-out expense a drawer posts by itself. 409 `NO_OPEN_SHIFT`,
 * `DRAWER_COUNTED`, `NOT_ENOUGH_CASH`, or `RELAY_OWNED` where the drawer runs on the Relay.
 */
export async function payFromDrawer(
  tx: Tx,
  input: { orgId: string; locationId: string; amountMinor: number; reason: string; byName: string },
): Promise<string> {
  await assertNotRelayOwned(tx, input.locationId);
  const shift = await openDrawer(tx, input.locationId);
  if (!shift) throw conflict('Open the cash drawer first to pay from it', 'NO_OPEN_SHIFT');
  if (shift.countedAt) throw drawerCounted();
  if (input.amountMinor > (await drawerCash(tx, shift)).expectedMinor)
    throw conflict('There is not that much cash in the drawer', 'NOT_ENOUGH_CASH');
  return addMovement(tx, shift.id, 'out', input);
}

/** Whether the drawer a payment came from is still open and not counted, so its cash can go back (locks it). */
export async function drawerStillCounting(tx: Tx, movementId: string): Promise<boolean> {
  const [out] = await tx
    .select({ shiftId: cashMovements.shiftId })
    .from(cashMovements)
    .where(eq(cashMovements.id, movementId));
  const [shift] = await tx.select().from(shifts).where(eq(shifts.id, out!.shiftId)).for('update');
  return shift?.status === 'open' && shift.countedAt === null;
}

/** Puts cash HQ paid out back into the same drawer, while it is still open and not counted. */
export async function returnToDrawer(
  tx: Tx,
  movementId: string,
  input: { orgId: string; locationId: string; amountMinor: number; reason: string; byName: string },
): Promise<void> {
  await assertNotRelayOwned(tx, input.locationId);
  const [out] = await tx
    .select({ shiftId: cashMovements.shiftId })
    .from(cashMovements)
    .where(eq(cashMovements.id, movementId));
  const shift = await openDrawer(tx, input.locationId);
  if (!shift || shift.id !== out?.shiftId)
    throw conflict(
      'That drawer is already closed: its count includes this payment',
      'SHIFT_CLOSED',
    );
  if (shift.countedAt) throw drawerCounted();
  await addMovement(tx, shift.id, 'in', input);
}

async function openDrawer(tx: Tx, locationId: string) {
  const [shift] = await tx
    .select()
    .from(shifts)
    .where(and(eq(shifts.locationId, locationId), eq(shifts.status, 'open')))
    .for('update');
  return shift;
}

async function addMovement(
  tx: Tx,
  shiftId: string,
  kind: 'in' | 'out',
  input: { orgId: string; amountMinor: number; reason: string; byName: string },
): Promise<string> {
  const [move] = await tx
    .insert(cashMovements)
    .values({
      orgId: input.orgId,
      shiftId,
      kind,
      amountMinor: input.amountMinor,
      reason: input.reason,
      createdByName: input.byName,
    })
    .returning({ id: cashMovements.id });
  return move!.id;
}
