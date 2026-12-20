import { schema } from '@tably/db/sqlite';
import { type RelayTakeover } from '@tably/pos-core';
import {
  relaySnapshotResponseSchema,
  type RelayOrderCounters,
  type RelaySnapshot,
  type RelayStatus,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import type { CloudClient, RelayKeys } from './cloud';
import type { RelayDb } from './db';

interface Held {
  version: string;
  snapshot: RelaySnapshot;
  receivedAt: Date;
}

/**
 * The HQ data the Relay runs its location on (down-sync, plan §6). Kept in SQLite so the Relay starts
 * offline with what it last had, and in memory for fast reads. Replaced whole when the version changes.
 */
export class HqData {
  private held: Held | null = null;

  constructor(
    private readonly db: RelayDb,
    /** Writes take their turn with the live data's transactions (Store.alone). */
    private readonly alone: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn(),
  ) {}

  /** Load what was stored, at start-up. */
  async load(): Promise<void> {
    const [row] = await this.db.select().from(schema.hqSnapshot).where(eq(schema.hqSnapshot.id, 1));
    this.held = row
      ? { version: row.version, snapshot: row.data as RelaySnapshot, receivedAt: row.receivedAt }
      : null;
  }

  get snapshot(): RelaySnapshot | null {
    return this.held?.snapshot ?? null;
  }

  /** When the copy held was downloaded (ISO), for `hqAt` on events. */
  get receivedAt(): string | null {
    return this.held?.receivedAt.toISOString() ?? null;
  }

  get version(): string | null {
    return this.held?.version ?? null;
  }

  summary(): RelayStatus['hqData'] {
    if (!this.held) return null;
    const { snapshot } = this.held;
    return {
      version: this.held.version,
      receivedAt: this.held.receivedAt.toISOString(),
      items: snapshot.menu.categories.reduce((n, c) => n + c.items.length, 0),
      staff: snapshot.staff.length,
      tables: snapshot.tables.filter((t) => t.isActive).length,
    };
  }

  /** Takes over the live data that comes with the first answer (plan §8.5; `takeover.ts`). */
  onTakeover: ((takeover: RelayTakeover) => Promise<void>) | null = null;

  /** Ask the cloud for changes since the version held; store a new snapshot. True when it changed. */
  async pull(
    cloud: CloudClient,
    signedBy: { keys: RelayKeys; credential: string },
  ): Promise<boolean> {
    const since = this.held ? `?since=${encodeURIComponent(this.held.version)}` : '';
    const res = relaySnapshotResponseSchema.parse(
      await cloud.request('GET', `/relay/snapshot${since}`, { signedBy }),
    );
    // First answer: take over the cloud's live data before keeping the copy, so a failure asks again.
    if (res.changed && res.takeover && this.onTakeover)
      await this.onTakeover(res.takeover as unknown as RelayTakeover);
    const locationId = res.changed ? res.snapshot.location.id : this.held?.snapshot.location.id;
    if (locationId) await this.numberOnFrom(locationId, res.orderCounters);
    if (!res.changed) return false;
    const receivedAt = new Date();
    await this.alone(() =>
      this.db
        .insert(schema.hqSnapshot)
        .values({ id: 1, version: res.version, data: res.snapshot, receivedAt })
        .onConflictDoUpdate({
          target: schema.hqSnapshot.id,
          set: { version: res.version, data: res.snapshot, receivedAt },
        }),
    );
    this.held = { version: res.version, snapshot: res.snapshot, receivedAt };
    return true;
  }

  /**
   * Raise the local order counters to the cloud's, so the next order takes a number the cloud has not used
   * (orders it took before this Relay was paired, or a Relay this one replaced). Never lowers them.
   */
  private async numberOnFrom(locationId: string, counters: RelayOrderCounters): Promise<void> {
    if (counters.length === 0) return;
    const { orderCounters } = schema;
    await this.alone(async () => {
      for (const c of counters)
        await this.db
          .insert(orderCounters)
          .values({ locationId, tradingDay: c.tradingDay, lastNumber: c.lastNumber })
          .onConflictDoUpdate({
            target: [orderCounters.locationId, orderCounters.tradingDay],
            set: { lastNumber: sql`max(${orderCounters.lastNumber}, excluded.last_number)` },
          });
    });
  }

  /** Forget it (the Relay was revoked or paired elsewhere). */
  async clear(): Promise<void> {
    await this.alone(() => this.db.delete(schema.hqSnapshot));
    this.held = null;
  }
}
