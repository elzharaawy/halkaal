import type { JournalEntryDraft } from '@tably/ledger';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import type { LedgerService } from './ledger/ledger-service';

export const QUEUE_NAMES = { ledgerPosting: 'ledger-posting', sync: 'sync' } as const;

export interface LedgerPostingJob {
  orgId: string;
  draft: JournalEntryDraft;
}

export interface SyncJob {
  orgId: string;
  locationId: string;
  batchId: string;
}

export interface Queues {
  ledgerPosting: Queue<LedgerPostingJob>;
  sync: Queue<SyncJob>;
  close(): Promise<void>;
}

/**
 * BullMQ queues and workers. Phase 0: the ledger worker posts entries through LedgerService;
 * the sync worker is a stub that acknowledges batches pushed by venue relays.
 */
export function startQueues(
  redisUrl: string,
  ledger: LedgerService,
  log: FastifyBaseLogger,
): Queues {
  const url = new URL(redisUrl);
  const connection: ConnectionOptions = {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    maxRetriesPerRequest: null,
  };

  const ledgerPosting = new Queue<LedgerPostingJob>(QUEUE_NAMES.ledgerPosting, { connection });
  const sync = new Queue<SyncJob>(QUEUE_NAMES.sync, { connection });

  const workers = [
    new Worker<LedgerPostingJob>(
      QUEUE_NAMES.ledgerPosting,
      async (job) => {
        const entry = await ledger.postEntry(job.data.orgId, job.data.draft);
        return { entryId: entry.id };
      },
      { connection, concurrency: 4 },
    ),
    new Worker<SyncJob>(
      QUEUE_NAMES.sync,
      async (job) => {
        log.info(
          { batchId: job.data.batchId, locationId: job.data.locationId },
          'sync batch received (stub)',
        );
        return { accepted: 0 };
      },
      { connection },
    ),
  ];

  // Redis being down is reported by /health; log each distinct error once instead of flooding.
  let lastError = '';
  const onError = (err: Error) => {
    if (err.message !== lastError) log.warn({ err: err.message }, 'queue connection error');
    lastError = err.message;
  };
  ledgerPosting.on('error', onError);
  sync.on('error', onError);
  for (const w of workers) w.on('error', onError);
  for (const w of workers) {
    w.on('failed', (job, err) =>
      log.error({ queue: w.name, jobId: job?.id, err: err.message }, 'job failed'),
    );
  }

  return {
    ledgerPosting,
    sync,
    async close() {
      await Promise.allSettled([
        ...workers.map((w) => w.close()),
        ledgerPosting.close(),
        sync.close(),
      ]);
    },
  };
}
