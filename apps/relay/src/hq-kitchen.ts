import { schema } from '@tably/db/sqlite';
import { HQ_KITCHEN_WATCH_MS, type HqKitchenCommand, type HqKitchenResult } from '@tably/domain';
import { hqItems, PosError, type EventActor } from '@tably/pos-core';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { RelayError } from './auth';
import { recallLast, setAvailable, ticketAndOrder } from './kitchen-routes';
import { bumpTicket, saveItems } from './kitchen-states';
import type { Store, Tenant, Writer } from './store';

const { commands } = schema;

/**
 * Taps in HQ's kitchen pages (docs/design/kitchen). This Relay is the only one that changes its tickets, so HQ asks, in the
 * answer to a batch, and the Relay does it: once by id, in one transaction with the ticket and its event, by the kitchen
 * screen's own rules. A tap on something that changed meanwhile does nothing. The event goes up at once and changes the
 * ticket in the cloud.
 */
export class HqKitchen {
  /** Answers the cloud has not confirmed. Lost at a restart, they are found again with their command. */
  private readonly results = new Map<string, HqKitchenResult>();
  private watchedUntil = 0;

  constructor(
    private readonly store: Store,
    private readonly log: Pick<FastifyBaseLogger, 'info'>,
    /** Whose tickets they are; null while the Relay is not paired. */
    private readonly tenant: () => Tenant | null,
  ) {}

  /** For a batch: how those ended that the cloud has not confirmed. */
  report(): { kitchenResults: HqKitchenResult[] } {
    return { kitchenResults: [...this.results.values()].slice(0, 200) };
  }

  /** The cloud answered a batch: what it carried is heard, and what HQ still wants gets done. True when something was. */
  async answered(
    sent: readonly HqKitchenResult[],
    wanted: readonly HqKitchenCommand[],
    watched: boolean,
  ): Promise<boolean> {
    if (watched) this.watchedUntil = Date.now() + HQ_KITCHEN_WATCH_MS;
    for (const s of sent) this.results.delete(s.id);
    for (const c of wanted) await this.run(c);
    return this.results.size > 0;
  }

  private async run(c: HqKitchenCommand): Promise<void> {
    const tenant = this.tenant();
    if (!tenant) return;
    const by: EventActor = { ...c.by, deviceId: 'hq', hqAt: null };
    const result = await this.store.write(
      tenant,
      async (w): Promise<HqKitchenResult> => {
        const [known] = await w.db
          .select({ response: commands.response })
          .from(commands)
          .where(eq(commands.commandId, c.id));
        if (known) return known.response as HqKitchenResult;
        let end: HqKitchenResult = { id: c.id, status: 'done', detail: null };
        try {
          await this.change(w, c, by);
        } catch (err) {
          // Refused by the rules, before anything was written.
          if (!(err instanceof PosError || err instanceof RelayError)) throw err;
          end = { id: c.id, status: 'refused', detail: err.message.slice(0, 300) };
        }
        await w.db.insert(commands).values({
          commandId: c.id,
          deviceId: 'hq',
          method: 'HQ',
          path: `kitchen/${c.action}`,
          status: end.status === 'done' ? 200 : 409,
          response: end,
        });
        return end;
      },
      { command: false },
    );
    this.results.set(c.id, result);
    this.log.info({ command: c.id, action: c.action, result: result.status }, 'kitchen tap in HQ');
  }

  private async change(w: Writer, c: HqKitchenCommand, by: EventActor): Promise<void> {
    const now = new Date();
    if (c.action === 'recall') {
      await recallLast(w, by, now);
      return;
    }
    const { ticket, order } = await ticketAndOrder(w.db, c.ticketId!);
    if (c.action === 'bump') {
      await bumpTicket(w, ticket, order, by, now, { onlyReady: true });
      return;
    }
    const changes = hqItems(
      { action: c.action, steps: c.steps },
      order.lines.filter((l) => l.ticketId === ticket.id),
      c.by.name,
      now.toISOString(),
    );
    // "Mark it sold out too", when the item was asked about just now: the cloud checked that this person may.
    for (const s of c.steps ?? []) {
      const item = 'ask' in s && s.ask.soldOut && changes.has(s.lineId);
      const menuItemId = item && order.lines.find((l) => l.id === s.lineId)?.menuItemId;
      if (menuItemId) await setAvailable(w, menuItemId, false, by);
    }
    await saveItems(w, order, changes, by, now);
  }

  /** Somebody has one of HQ's kitchen pages open. */
  get watched(): boolean {
    return Date.now() < this.watchedUntil;
  }
}
