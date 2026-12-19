import { schema } from '@tably/db/sqlite';
import { and, count, eq, isNull, lte, or } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { RelayDb } from './db';

export interface SyncStatus {
  cloud: 'unknown' | 'ok' | 'down';
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  pending: number;
}

export interface SyncWorkerOptions {
  db: RelayDb;
  apiUrl: string;
  intervalMs: number;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'debug'>;
  fetch?: typeof fetch;
  maxBackoffMs?: number;
}

/**
 * Pushes the outbox to the cloud API. Phase 0 stub: checks the API is reachable (GET /health)
 * with exponential backoff and counts what is due; sending batches arrives with the first synced
 * feature.
 */
export class SyncWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;
  readonly status: SyncStatus = {
    cloud: 'unknown',
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastError: null,
    consecutiveFailures: 0,
    pending: 0,
  };

  /**
   * How to check the cloud. Unpaired: the public health check. Paired: a signed request, which also proves
   * the credential still works and lets HQ show the Relay as online.
   */
  probe: (() => Promise<void>) | null = null;

  constructor(private readonly opts: SyncWorkerOptions) {}

  start(): void {
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** Delay before the next run: the interval, doubled per consecutive failure, capped. */
  nextDelayMs(): number {
    const max = this.opts.maxBackoffMs ?? 5 * 60_000;
    return Math.min(this.opts.intervalMs * 2 ** this.status.consecutiveFailures, max);
  }

  private async loop(): Promise<void> {
    await this.tick();
    if (!this.stopped) this.timer = setTimeout(() => void this.loop(), this.nextDelayMs());
  }

  async tick(): Promise<SyncStatus> {
    const now = new Date();
    this.status.lastAttemptAt = now.toISOString();
    this.status.pending = await this.countDue(now);
    try {
      if (this.probe) await this.probe();
      else {
        const res = await (this.opts.fetch ?? fetch)(`${this.opts.apiUrl}/api/v1/health`, {
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) throw new Error(`API health returned ${res.status}`);
      }
      if (this.status.cloud !== 'ok')
        this.opts.log.info({ apiUrl: this.opts.apiUrl }, 'cloud API reachable');
      this.status.cloud = 'ok';
      this.status.lastSuccessAt = now.toISOString();
      this.status.lastError = null;
      this.status.consecutiveFailures = 0;
      if (this.status.pending > 0) {
        this.opts.log.debug(
          { pending: this.status.pending },
          'outbox items due (sending not implemented in phase 0)',
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.status.cloud !== 'down')
        this.opts.log.warn({ err: message }, 'cloud API unreachable: running offline');
      this.status.cloud = 'down';
      this.status.lastError = message;
      this.status.consecutiveFailures += 1;
    }
    return this.status;
  }

  private async countDue(now: Date): Promise<number> {
    const { outbox } = schema;
    const [row] = await this.opts.db
      .select({ n: count() })
      .from(outbox)
      .where(
        and(
          eq(outbox.status, 'pending'),
          or(isNull(outbox.nextAttemptAt), lte(outbox.nextAttemptAt, now)),
        ),
      );
    return row?.n ?? 0;
  }
}
