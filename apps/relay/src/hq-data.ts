import { schema } from '@tably/db/sqlite';
import { type RelayTakeover } from '@tably/pos-core';
import {
  relaySnapshotResponseSchema,
  type RelayOrderCounters,
  type RelaySnapshot,
  type RelayStatus,
} from '@tably/domain';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { CloudClient, RelayKeys } from './cloud';
import { CustomerBook } from './customers';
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
  /** Beside the copy, not in it: what guests owe changes all day. */
  readonly customers: CustomerBook;

  constructor(
    private readonly db: RelayDb,
    /** Writes take their turn with the live data's transactions (Store.alone). */
    private readonly alone: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn(),
  ) {
    this.customers = new CustomerBook(db, alone);
  }

  /** Load what was stored, at start-up. */
  async load(): Promise<void> {
    const [row] = await this.db.select().from(schema.hqSnapshot).where(eq(schema.hqSnapshot.id, 1));
    this.held = row
      ? { version: row.version, snapshot: row.data as RelaySnapshot, receivedAt: row.receivedAt }
      : null;
    await this.customers.load();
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
    const known = await this.alone(() => this.settledAvailability());
    const asked = new URLSearchParams();
    if (this.held) asked.set('since', this.held.version);
    if (this.customers.version) asked.set('customers', this.customers.version);
    const res = relaySnapshotResponseSchema.parse(
      await cloud.request('GET', `/relay/snapshot${asked.size ? `?${asked}` : ''}`, {
        signedBy,
      }),
    );
    // First answer: take over the cloud's live data before keeping the copy, so a failure asks again.
    if (res.changed && res.takeover && this.onTakeover)
      await this.onTakeover(res.takeover as unknown as RelayTakeover);
    const locationId = res.changed ? res.snapshot.location.id : this.held?.snapshot.location.id;
    if (locationId) await this.numberOnFrom(locationId, res.orderCounters);
    if (res.customers) await this.customers.take(res.customers);
    if (!res.changed) {
      await this.dropAvailability(known);
      return false;
    }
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
    await this.dropAvailability(known);
    return true;
  }

  /**
   * Items sold out (or back) on this Relay whose change the cloud has already confirmed. An HQ copy asked for after
   * this knows of them, and of anything decided in HQ since: from then on the copy counts, not this Relay's row.
   */
  private async settledAvailability() {
    const { itemAvailability: a, outbox } = schema;
    const waiting = new Set(
      (
        await this.db
          .select({ id: outbox.aggregateId })
          .from(outbox)
          .where(and(eq(outbox.kind, 'item.availability_set'), ne(outbox.status, 'sent')))
      ).map((r) => r.id),
    );
    return (await this.db.select().from(a)).filter((r) => !waiting.has(r.itemId));
  }

  /** Drop those rows, except one a kitchen screen has changed again in the meantime. */
  private async dropAvailability(
    rows: Awaited<ReturnType<HqData['settledAvailability']>>,
  ): Promise<void> {
    const { itemAvailability: a } = schema;
    if (rows.length === 0) return;
    await this.alone(async () => {
      for (const r of rows)
        await this.db
          .delete(a)
          .where(
            and(
              eq(a.itemId, r.itemId),
              eq(a.updatedAt, r.updatedAt),
              eq(a.isAvailable, r.isAvailable),
            ),
          );
    });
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
    await this.customers.clear();
    this.held = null;
  }
}
