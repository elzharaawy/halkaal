import { schema } from '@tably/db/sqlite';
import { relaySnapshotResponseSchema, type RelaySnapshot, type RelayStatus } from '@tably/domain';
import { eq } from 'drizzle-orm';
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

  /** Ask the cloud for changes since the version held; store a new snapshot. True when it changed. */
  async pull(
    cloud: CloudClient,
    signedBy: { keys: RelayKeys; credential: string },
  ): Promise<boolean> {
    const since = this.held ? `?since=${encodeURIComponent(this.held.version)}` : '';
    const res = relaySnapshotResponseSchema.parse(
      await cloud.request('GET', `/relay/snapshot${since}`, { signedBy }),
    );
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

  /** Forget it (the Relay was revoked or paired elsewhere). */
  async clear(): Promise<void> {
    await this.alone(() => this.db.delete(schema.hqSnapshot));
    this.held = null;
  }
}
