import { schema } from '@tably/db/sqlite';
import type { HqCloseCommand, HqCloseResult } from '@tably/domain';
import { closeFromHq, PosError, type EventActor } from '@tably/pos-core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { RelayDb } from './db';
import { drawerCash, loadShift, saveShift } from './drawer-routes';
import type { Store } from './store';

const { hqCloses } = schema;

type Tenant = Parameters<Store['write']>[0];

/**
 * Closing the drawer from HQ (docs/phase-10-plan.md, part 3). This Relay is the only one that changes its drawer, so HQ asks,
 * in the answer to a batch, and the Relay does it: once by id, in one transaction with the drawer and its events, and only if
 * the drawer still holds what HQ saw. The events close the drawer in the cloud and post its entries, like a close on the till.
 * Refused, nothing changes here, and the reason goes up with the next batch.
 */
export class HqCloses {
  /** Until when to report often: somebody in HQ is waiting for the answer. */
  private busyUntil = 0;

  constructor(
    private readonly store: Store,
    private readonly log: Pick<FastifyBaseLogger, 'info'>,
    /** Whose drawer it is; null while the Relay is not paired. */
    private readonly tenant: () => Tenant | null,
  ) {}

  /** For a batch: how those ended that the cloud has not confirmed. Called with the connection held. */
  async report(db: RelayDb): Promise<{ closeResults: HqCloseResult[] }> {
    const rows = await db.select().from(hqCloses).where(isNull(hqCloses.reportedAt)).limit(50);
    return {
      closeResults: rows.map((r) => ({ id: r.id, status: r.status, detail: r.detail })),
    };
  }

  /** The cloud answered a batch: what it carried is heard, and what HQ still wants gets done. True when something was. */
  async answered(
    sent: readonly HqCloseResult[],
    wanted: readonly HqCloseCommand[],
  ): Promise<boolean> {
    if (sent.length)
      await this.store.read((db) =>
        db
          .update(hqCloses)
          .set({ reportedAt: new Date() })
          .where(
            and(
              isNull(hqCloses.reportedAt),
              inArray(
                hqCloses.id,
                sent.map((s) => s.id),
              ),
            ),
          ),
      );
    let did = false;
    for (const c of wanted) did = (await this.run(c)) || did;
    if (did) this.busyUntil = Date.now() + 60_000;
    return did;
  }

  private async run(c: HqCloseCommand): Promise<boolean> {
    const tenant = this.tenant();
    if (!tenant) return false;
    const result = await this.store.write(
      tenant,
      async (w) => {
        const [known] = await w.db
          .select({ id: hqCloses.id })
          .from(hqCloses)
          .where(eq(hqCloses.id, c.id));
        if (known) return null;
        const end = async (status: 'done' | 'refused', detail: string | null) => {
          await w.db.insert(hqCloses).values({ id: c.id, shiftId: c.shiftId, status, detail });
          return status;
        };
        const shift = await loadShift(w.db, c.shiftId);
        if (!shift) return end('refused', 'This drawer is not on the Relay');
        const now = new Date();
        let done: ReturnType<typeof closeFromHq>;
        try {
          done = closeFromHq(
            shift,
            (await drawerCash(w.db, shift)).expectedMinor,
            c,
            c.by.name,
            now,
          );
        } catch (err) {
          if (!(err instanceof PosError)) throw err;
          return end('refused', err.message.slice(0, 300));
        }
        const by: EventActor = { ...c.by, deviceId: 'hq', hqAt: null };
        const { closedAt, closedByName, closeApprovedByName, ...counted } = done.closing;
        // Counted, then closed: the same two steps, and events, as on the till.
        if (done.recounted) {
          Object.assign(shift, counted, { status: 'open' });
          w.emit({
            type: 'shift.counted',
            occurredAt: now.toISOString(),
            by,
            shift: structuredClone(shift),
          });
        }
        Object.assign(shift, { status: 'closed', closedAt, closedByName, closeApprovedByName });
        await saveShift(w.db, shift);
        w.emit({
          type: 'shift.closed',
          occurredAt: now.toISOString(),
          by,
          shift,
          hqCloseId: c.id,
        });
        return end('done', null);
      },
      { command: false },
    );
    if (result) this.log.info({ command: c.id, shift: c.shiftId, result }, 'drawer close from HQ');
    return result !== null;
  }

  get hurry(): boolean {
    return Date.now() < this.busyUntil;
  }
}
