import { schema } from '@tably/db/sqlite';
import { newId } from '@tably/domain';
import { aggregateOf, type RelayEvent } from '@tably/pos-core';
import { max } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { RelayError } from './auth';
import { recordCommand } from './commands';
import type { RelayDb } from './db';

export interface Tenant {
  orgId: string;
  businessId: string;
  locationId: string;
}

export interface Writer {
  db: RelayDb;
  /** Queue an event; it is written to the outbox in the same transaction as the change. */
  emit: (event: RelayEvent) => void;
}

/**
 * The Relay's live data access. There is one SQLite connection, so requests take turns: a change and its
 * events are one transaction that no other request can see half-done (plan §6: a change is never saved
 * without its event).
 */
export class Store {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    readonly db: RelayDb,
    private readonly sqlite: DatabaseSync,
  ) {}

  private closedFor: string | null = null;

  /**
   * Refuse every read and write from now on (503 `RELAY_UPDATING`): the Relay is about to restart into an update and
   * its database was just backed up, so nothing may change it any more. Call inside `alone`.
   */
  closeForUpdate(version: string): void {
    this.closedFor = version;
  }

  /** Run `fn` when no other read or write is running. */
  alone<T>(fn: () => Promise<T>): Promise<T> {
    const guarded = () => {
      if (this.closedFor)
        return Promise.reject(
          new RelayError(
            503,
            'RELAY_UPDATING',
            `The Relay is restarting into version ${this.closedFor}: try again in a minute`,
          ),
        );
      return fn();
    };
    const run = this.tail.then(guarded, guarded);
    this.tail = run.catch(() => undefined);
    return run;
  }

  read<T>(fn: (db: RelayDb) => Promise<T>): Promise<T> {
    return this.alone(() => fn(this.db));
  }

  /** Several writes that are no change to the location's live data (no events): all of them or none. */
  transaction<T>(fn: (db: RelayDb) => Promise<T>): Promise<T> {
    return this.alone(async () => {
      this.sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this.db);
        this.sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        this.sqlite.exec('ROLLBACK');
        throw err;
      }
    });
  }

  /**
   * A change for `tenant`: everything `fn` writes, plus the events it emits, commits together or not at all.
   * Inside a request with a command id the command is recorded in the same transaction (`commands.ts`);
   * `command: false` for a write that is not the request's change (a wrong PIN counted on the way).
   */
  write<T>(
    tenant: Tenant,
    fn: (w: Writer) => Promise<T>,
    opts: { command?: boolean } = {},
  ): Promise<T> {
    return this.alone(async () => {
      this.sqlite.exec('BEGIN IMMEDIATE');
      try {
        let result!: T;
        const change = async () => {
          const events: RelayEvent[] = [];
          result = await fn({ db: this.db, emit: (e) => events.push(e) });
          await this.append(tenant, events);
        };
        let committed = () => {};
        if (opts.command === false) await change();
        else committed = await recordCommand(this.db, change);
        this.sqlite.exec('COMMIT');
        committed();
        return result;
      } catch (err) {
        this.sqlite.exec('ROLLBACK');
        throw err;
      }
    });
  }

  /** Number the events after the last one (1, 2, 3, ... with no gaps) and add them to the outbox. */
  private async append(tenant: Tenant, events: RelayEvent[]): Promise<void> {
    if (events.length === 0) return;
    const { outbox } = schema;
    const [row] = await this.db.select({ last: max(outbox.seq) }).from(outbox);
    let seq = row?.last ?? 0;
    for (const event of events) {
      seq += 1;
      await this.db.insert(outbox).values({
        id: newId(),
        ...tenant,
        kind: event.type,
        payload: event,
        seq,
        aggregateId: aggregateOf(event),
        occurredAt: new Date(event.occurredAt),
        deviceId: event.by.deviceId,
      });
    }
  }
}
