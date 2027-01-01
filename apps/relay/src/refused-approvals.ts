import { schema } from '@tably/db/sqlite';
import { approvalSchema, type Approval, type ApprovalAlert } from '@tably/domain';
import type { EventApprover } from '@tably/pos-core';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import { eventTime } from './event-time';
import { parse } from './parse';
import type { Store } from './store';

const { refusedApprovals } = schema;

/** What the change was about, for the manager who reads the alert. */
export type AlertFacts = Pick<
  ApprovalAlert,
  'kind' | 'orderId' | 'orderNumber' | 'tableName' | 'orderType' | 'amountMinor' | 'what' | 'reason'
>;

/** The answers that mean "this PIN does not approve it". Anything else is about the change itself. */
const REFUSALS = new Set(['INVALID_PIN', 'PIN_LOCKED', 'NOT_AN_APPROVER', 'APPROVAL_REQUIRED']);

/** A refused offline PIN sent again (its answer was lost): the same answer, and the PIN is not checked again. */
export async function answerRefused(store: Store, commandId: string): Promise<void> {
  const [row] = await store.read((db) =>
    db.select().from(refusedApprovals).where(eq(refusedApprovals.id, commandId)),
  );
  if (row) throw new RelayError(row.statusCode, row.code, row.message, { alertId: row.id });
}

/**
 * Like `auth.authorise`, for changes a tablet may queue while it is cut off. A PIN given offline is always checked, also
 * when the person signed in could have done it alone; when it is refused, the refusal is kept for the terminals and sent
 * to the cloud, and the change goes no further.
 */
export async function authoriseQueued(
  { auth, store }: { auth: RelayAuth; store: Store },
  req: FastifyRequest,
  claims: StaffClaims,
  permission: string,
  approval: Approval | undefined,
  facts: (db: RelayDb) => Promise<AlertFacts>,
): Promise<EventApprover | null> {
  const sealed = req.sealedApproval;
  if (!sealed) return auth.authorise(claims, permission, approval);
  try {
    return await auth.authorise({ ...claims, perms: [] }, permission, approval);
  } catch (e) {
    if (!(e instanceof RelayError) || !REFUSALS.has(e.code)) throw e;
    const { identity, snapshot } = auth.venue();
    const nameOf = (id: string) =>
      snapshot.staff.find((m) => m.membershipId === id)?.displayName ?? 'Someone';
    const time = eventTime(req);
    const refusal = sealed.opened ? e.message : 'The PIN could not be read';
    await store.write(
      identity,
      async (w) => {
        const alert: ApprovalAlert = {
          ...(await facts(w.db)),
          id: sealed.commandId,
          staffName: nameOf(claims.mid),
          managerName: nameOf(sealed.membershipId),
          refusal,
          occurredAt: time.at.toISOString(),
          refusedAt: time.receivedAt.toISOString(),
        };
        const added = await w.db
          .insert(refusedApprovals)
          .values({
            id: alert.id,
            statusCode: e.statusCode,
            code: e.code,
            message: refusal,
            data: alert,
            refusedAt: time.receivedAt,
          })
          .onConflictDoNothing()
          .returning({ id: refusedApprovals.id });
        if (added.length === 0) return;
        w.emit({
          type: 'approval.refused',
          occurredAt: alert.occurredAt,
          receivedAt: alert.refusedAt,
          by: {
            membershipId: claims.mid,
            name: alert.staffName,
            deviceId: claims.did,
            hqAt: claims.hq ?? null,
          },
          alert,
        });
      },
      // The change itself did not happen.
      { command: false },
    );
    throw new RelayError(e.statusCode, e.code, refusal, { alertId: sealed.commandId });
  }
}

/** The alerts every terminal of the venue shows, until a manager has seen them. */
export function registerApprovalAlerts(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  app.get('/api/v1/locations/:locationId/approval-alerts', async (req) => {
    await auth.pos(req);
    const { locationId } = parse(z.object({ locationId: z.uuid() }), req.params);
    if (locationId !== auth.venue().identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
    const rows = await store.read((db) =>
      db
        .select({ data: refusedApprovals.data })
        .from(refusedApprovals)
        .where(isNull(refusedApprovals.seenAt))
        .orderBy(asc(refusedApprovals.refusedAt)),
    );
    return { alerts: rows.map((r) => r.data as ApprovalAlert) };
  });

  app.post('/api/v1/approval-alerts/:id/seen', async (req) => {
    const claims = await auth.pos(req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(z.object({ approval: approvalSchema.optional() }), req.body ?? {});
    const manager = await auth.authorise(claims, 'orders:void', b.approval);
    const { identity, snapshot } = auth.venue();
    const name =
      manager?.name ??
      snapshot.staff.find((m) => m.membershipId === claims.mid)?.displayName ??
      'A manager';
    return store.write(identity, async (w) => {
      const [row] = await w.db
        .select({ id: refusedApprovals.id })
        .from(refusedApprovals)
        .where(eq(refusedApprovals.id, id));
      if (!row) throw new RelayError(404, 'NOT_FOUND', 'Alert not found');
      await w.db
        .update(refusedApprovals)
        .set({ seenAt: new Date(), seenByName: name })
        .where(and(eq(refusedApprovals.id, id), isNull(refusedApprovals.seenAt)));
      return { seen: true };
    });
  });
}
