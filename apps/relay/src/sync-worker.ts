import { schema } from '@tably/db/sqlite';
import {
  RELAY_BATCH_MAX_BYTES,
  RELAY_BATCH_MAX_EVENTS,
  type HqCloseCommand,
  type HqCloseResult,
  type HqKitchenCommand,
  type HqKitchenResult,
  type RelayEventAck,
  type PrinterCommand,
  type PrinterCommandResult,
  type RelayEventBatch,
  type RelayPrinter,
  type RelaySoftware,
} from '@tably/domain';
import { and, asc, count, eq, isNotNull, lt, lte, min, sql, sum } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { assertTably } from './cloud';
import type { RelayDb } from './db';

export interface SyncStatus {
  cloud: 'unknown' | 'ok' | 'down';
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** Events waiting to be sent, the oldest one's time and their size. */
  pending: number;
  oldestPendingAt: string | null;
  pendingBytes: number;
  /** The last seq the cloud confirmed, and when events last went up. */
  lastSyncedSeq: number;
  lastUploadAt: string | null;
  /** Events of this Relay the cloud set aside (quarantine), as of the last batch: HQ must look at them. */
  held: number;
  /** When the cloud stopped answering (null while online). */
  offlineSince: string | null;
  /** Wait before the next attempt (the interval, doubled per failure). */
  nextAttemptInMs: number;
  /**
   * Cloud clock minus this Relay's clock (ms), measured on the last batch (or from the cloud's refusal when it is
   * so far off that signed requests fail). The console warns past `RELAY_CLOCK_WARN_MS` (plan §8.7).
   */
  clockOffsetMs: number | null;
}

export interface SyncWorkerOptions {
  db: RelayDb;
  apiUrl: string;
  /** Sent with the health check (`accessHeaders`). */
  headers?: Record<string, string>;
  intervalMs: number;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'debug'>;
  fetch?: typeof fetch;
  maxBackoffMs?: number;
  /** Runs a database step when no request is using the connection (the Store's queue). */
  alone?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Batches per tick, so a long backlog does not hold the loop forever (the next tick goes on). */
  maxBatchesPerTick?: number;
  /** Events per batch (tests use small batches; default 200). */
  batchSize?: number;
  /** The Relay's version and update state, reported with every batch (HQ shows it). */
  software?: () => RelaySoftware;
}

/** Sent events are kept this long for support, then deleted (plan §6). */
const KEEP_SENT_MS = 30 * 24 * 60 * 60_000;

/** Between batches while HQ waits for a printer's answer, or looks at the kitchen. */
const HURRY_MS = 2_000;

/**
 * Pushes the outbox to the cloud (plan §6). Each tick checks the cloud (`probe`: the signed HQ data pull once
 * paired), then sends the pending events oldest first in batches of at most 200 events / 512 KB to `upload`.
 * Only the events the cloud confirms (`lastSeq`) are marked sent, so a dropped connection, a lost answer or a
 * restart just sends them again, and the cloud skips what it already applied: every event takes effect once.
 */
export class SyncWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;
  private running: Promise<SyncStatus> | null = null;
  readonly status: SyncStatus = {
    cloud: 'unknown',
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastError: null,
    consecutiveFailures: 0,
    pending: 0,
    oldestPendingAt: null,
    pendingBytes: 0,
    lastSyncedSeq: 0,
    lastUploadAt: null,
    held: 0,
    offlineSince: null,
    nextAttemptInMs: 0,
    clockOffsetMs: null,
  };

  /**
   * How to check the cloud. Unpaired: the public health check. Paired: a signed request, which also proves
   * the credential still works and lets HQ show the Relay as online.
   */
  probe: (() => Promise<void>) | null = null;

  /** Send a batch (set once paired). */
  upload: ((batch: RelayEventBatch) => Promise<RelayEventAck>) | null = null;

  /** Printers managed from HQ (`printer-commands.ts`): what goes up with a batch, and what comes back with its answer. */
  printers: {
    /** Called with the connection held. */
    report(
      db: RelayDb,
    ): Promise<{ printers: RelayPrinter[]; printerResults: PrinterCommandResult[] }>;
    answered(
      sent: readonly PrinterCommandResult[],
      wanted: readonly PrinterCommand[],
    ): Promise<void>;
    readonly hurry: boolean;
  } | null = null;

  /** Drawers HQ asks to close (`hq-closes.ts`): how they ended goes up, new ones come back. */
  closes: {
    /** Called with the connection held. */
    report(db: RelayDb): Promise<{ closeResults: HqCloseResult[] }>;
    /** True when it did something: its events go up at once. */
    answered(sent: readonly HqCloseResult[], wanted: readonly HqCloseCommand[]): Promise<boolean>;
    readonly hurry: boolean;
  } | null = null;

  /** Taps in HQ's kitchen pages (`hq-kitchen.ts`): how they ended goes up, new ones come back. */
  kitchen: {
    report(): { kitchenResults: HqKitchenResult[] };
    /** True when there is an answer, and its events, to send at once. */
    answered(
      sent: readonly HqKitchenResult[],
      wanted: readonly HqKitchenCommand[],
      watched: boolean,
    ): Promise<boolean>;
    readonly watched: boolean;
  } | null = null;

  /** After an upload: records somebody else changed are compared with the cloud (`compare.ts`). */
  compare: ((othersMark: string | null) => Promise<void>) | null = null;
  private othersMark: string | null = null;

  /** When `probe` last went well: the HQ copy is not asked for with every quick batch while HQ looks at the kitchen. */
  private probedAt = 0;

  constructor(private readonly opts: SyncWorkerOptions) {
    this.status.nextAttemptInMs = opts.intervalMs;
  }

  private alone<T>(fn: () => Promise<T>): Promise<T> {
    return this.opts.alone ? this.opts.alone(fn) : fn();
  }

  start(): void {
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** "Retry sync now": run a tick at once and start the schedule again from it. */
  async now(): Promise<SyncStatus> {
    clearTimeout(this.timer);
    this.probedAt = 0;
    const status = await this.tick();
    if (!this.stopped) this.timer = setTimeout(() => void this.loop(), this.nextDelayMs());
    return status;
  }

  /** Delay before the next run: the interval, doubled per consecutive failure, capped. */
  nextDelayMs(): number {
    const max = this.opts.maxBackoffMs ?? 5 * 60_000;
    // Someone in HQ is watching a printer change, a test page, a drawer being closed or the kitchen.
    if (
      (this.printers?.hurry || this.closes?.hurry || this.kitchen?.watched) &&
      this.status.consecutiveFailures === 0
    )
      return Math.min(this.opts.intervalMs, HURRY_MS);
    return Math.min(this.opts.intervalMs * 2 ** this.status.consecutiveFailures, max);
  }

  private async loop(): Promise<void> {
    await this.tick();
    if (!this.stopped) this.timer = setTimeout(() => void this.loop(), this.nextDelayMs());
  }

  /** One run; a run already going is joined, never doubled. */
  tick(): Promise<SyncStatus> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<SyncStatus> {
    const now = new Date();
    this.status.lastAttemptAt = now.toISOString();
    try {
      if (this.probe) {
        const due = Date.now() - this.probedAt >= this.opts.intervalMs;
        if (due || !this.kitchen?.watched || this.status.consecutiveFailures > 0) {
          await this.probe();
          this.probedAt = Date.now();
        }
      } else {
        const res = await (this.opts.fetch ?? fetch)(`${this.opts.apiUrl}/api/v1/health`, {
          headers: this.opts.headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(5_000),
        });
        assertTably(res);
        if (!res.ok) throw new Error(`API health returned ${res.status}`);
      }
      if (this.upload) await this.flush(this.upload);
      await this.compare?.(this.othersMark);
      if (this.status.cloud !== 'ok')
        this.opts.log.info({ apiUrl: this.opts.apiUrl }, 'cloud API reachable');
      this.status.cloud = 'ok';
      this.status.lastSuccessAt = new Date().toISOString();
      this.status.lastError = null;
      this.status.consecutiveFailures = 0;
      this.status.offlineSince = null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cloudTime = (err as { code?: string; details?: { cloudTime?: string } }).details
        ?.cloudTime;
      if ((err as { code?: string }).code === 'RELAY_CLOCK_SKEW' && cloudTime)
        this.status.clockOffsetMs = Date.parse(cloudTime) - Date.now();
      if (this.status.cloud !== 'down')
        this.opts.log.warn({ err: message }, 'cloud API unreachable: running offline');
      this.status.cloud = 'down';
      this.status.lastError = message;
      this.status.consecutiveFailures += 1;
      this.status.offlineSince ??= now.toISOString();
    }
    await this.refreshQueue();
    this.status.nextAttemptInMs = this.nextDelayMs();
    return this.status;
  }

  /**
   * Revoked or replaced in HQ (plan §8.5): send everything still queued (the cloud takes what was made before the
   * revocation and holds the rest for HQ), then empty the outbox so a new pairing starts its stream at seq 1.
   * Throws when the cloud cannot be reached, so the credential is kept and the next tick tries again.
   */
  async drainAndForget(): Promise<{ sent: number }> {
    const { outbox } = schema;
    const before = await this.alone(() =>
      this.opts.db.select({ n: count() }).from(outbox).where(eq(outbox.status, 'pending')),
    );
    if (this.upload) await this.flush(this.upload, Number.POSITIVE_INFINITY);
    const [left] = await this.alone(() =>
      this.opts.db.select({ n: count() }).from(outbox).where(eq(outbox.status, 'pending')),
    );
    if ((left?.n ?? 0) > 0) throw new Error('The cloud did not take every queued change yet');
    await this.alone(() => this.opts.db.delete(outbox));
    this.status.lastSyncedSeq = 0;
    this.status.held = 0;
    this.othersMark = null;
    return { sent: before[0]?.n ?? 0 };
  }

  /**
   * Send what is pending, batch after batch. With nothing pending, one empty batch still goes up: it tells HQ
   * the queue is empty and when the Relay last synced.
   */
  private async flush(
    upload: NonNullable<SyncWorker['upload']>,
    max = this.opts.maxBatchesPerTick ?? 50,
  ): Promise<void> {
    const { outbox } = schema;
    for (let i = 0; i < max; i++) {
      const batch = await this.alone(() => this.nextBatch());
      const sentAt = Date.now();
      const ack = await upload(batch);
      // The cloud's clock at about the middle of the round trip.
      this.status.clockOffsetMs = Math.round(
        Date.parse(ack.receivedAt) - (sentAt + Date.now()) / 2,
      );
      await this.printers
        ?.answered(batch.printerResults ?? [], ack.printerCommands ?? [])
        // Never in the way of the sales: asked again with the next batch.
        .catch((err: unknown) => this.opts.log.warn({ err }, 'printer changes from HQ failed'));
      const closed = await (
        this.closes?.answered(batch.closeResults ?? [], ack.closeCommands ?? []) ??
        Promise.resolve(false)
      ).catch((err: unknown) => {
        this.opts.log.warn({ err }, 'closing the drawer from HQ failed');
        return false;
      });
      const cooked = await (
        this.kitchen?.answered(
          batch.kitchenResults ?? [],
          ack.kitchenCommands ?? [],
          ack.kitchenWatched ?? false,
        ) ?? Promise.resolve(false)
      ).catch((err: unknown) => {
        this.opts.log.warn({ err }, 'a kitchen tap from HQ failed');
        return false;
      });
      this.othersMark = ack.othersMark ?? null;
      const confirmed = ack.lastSeq;
      if (confirmed > 0)
        await this.alone(() =>
          this.opts.db
            .update(outbox)
            .set({ status: 'sent', sentAt: new Date(), lastError: null })
            .where(
              and(eq(outbox.status, 'pending'), isNotNull(outbox.seq), lte(outbox.seq, confirmed)),
            ),
        );
      this.status.lastSyncedSeq = confirmed;
      this.status.held = ack.held;
      if (batch.events.length) this.status.lastUploadAt = new Date().toISOString();
      const last = batch.events.at(-1)?.seq ?? 0;
      // The cloud stopped short of the batch: try again next tick rather than loop.
      if ((closed || cooked) && confirmed >= last) continue;
      if (batch.events.length === 0 || confirmed < last || batch.queue.pending === 0) break;
    }
    await this.alone(() =>
      this.opts.db
        .delete(outbox)
        .where(
          and(eq(outbox.status, 'sent'), lt(outbox.sentAt, new Date(Date.now() - KEEP_SENT_MS))),
        ),
    );
  }

  /** The oldest pending events, up to 200 or 512 KB (always at least one), plus what stays queued after them. */
  private async nextBatch(): Promise<RelayEventBatch> {
    const { outbox } = schema;
    const rows = await this.opts.db
      .select({
        seq: outbox.seq,
        kind: outbox.kind,
        aggregateId: outbox.aggregateId,
        occurredAt: outbox.occurredAt,
        createdAt: outbox.createdAt,
        payload: outbox.payload,
      })
      .from(outbox)
      .where(and(eq(outbox.status, 'pending'), isNotNull(outbox.seq)))
      .orderBy(asc(outbox.seq))
      .limit(this.opts.batchSize ?? RELAY_BATCH_MAX_EVENTS);
    const events: RelayEventBatch['events'] = [];
    let bytes = 0;
    for (const r of rows) {
      const size = JSON.stringify(r.payload).length;
      if (events.length > 0 && bytes + size > RELAY_BATCH_MAX_BYTES) break;
      bytes += size;
      events.push({
        seq: r.seq!,
        type: r.kind,
        aggregateId: r.aggregateId ?? '',
        occurredAt: (r.occurredAt ?? r.createdAt).toISOString(),
        payload: r.payload as Record<string, unknown>,
      });
    }
    const [left] = await this.opts.db
      .select({ n: count(), oldest: min(outbox.occurredAt) })
      .from(outbox)
      .where(
        and(
          eq(outbox.status, 'pending'),
          isNotNull(outbox.seq),
          events.length ? sql`${outbox.seq} > ${events.at(-1)!.seq}` : undefined,
        ),
      );
    return {
      events,
      sentAt: new Date().toISOString(),
      queue: {
        pending: left?.n ?? 0,
        oldestAt: left?.oldest ? new Date(left.oldest).toISOString() : null,
      },
      ...(this.opts.software ? { software: this.opts.software() } : {}),
      ...(await this.printers?.report(this.opts.db)),
      ...(await this.closes?.report(this.opts.db)),
      ...this.kitchen?.report(),
    };
  }

  /** Pending count, oldest and size, for the console. */
  private async refreshQueue(): Promise<void> {
    const { outbox } = schema;
    const [row] = await this.alone(() =>
      this.opts.db
        .select({
          n: count(),
          oldest: min(sql<number>`coalesce(${outbox.occurredAt}, ${outbox.createdAt})`),
          bytes: sum(sql`length(${outbox.payload})`),
        })
        .from(outbox)
        .where(eq(outbox.status, 'pending')),
    );
    this.status.pending = row?.n ?? 0;
    this.status.oldestPendingAt = row?.oldest ? new Date(Number(row.oldest)).toISOString() : null;
    this.status.pendingBytes = Number(row?.bytes ?? 0);
  }
}
