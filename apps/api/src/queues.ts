import type { JournalEntryDraft } from '@tably/ledger';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from './db';
import type { LedgerService } from './ledger/ledger-service';
import { postEveryMonth } from './finance/assets';
import { noteEveryDevice } from './notifications/events';
import { expireEveryOrg } from './online/online-orders';
import { anonymiseEveryOrg } from './online/retention';
import { rollStaleDays } from './reports/rollup-job';
import { applyDueMethodChanges } from './stock/method-change';
import { reconcileEveryBusiness } from './stock/reconcile-job';

export const QUEUE_NAMES = {
  ledgerPosting: 'ledger-posting',
  sync: 'sync',
  stockReconcile: 'stock-reconcile',
  salesRollup: 'sales-rollup',
  reportSchedule: 'report-schedule',
  onlineExpiry: 'online-order-expiry',
  guestRetention: 'online-guest-retention',
  guestMail: 'online-guest-mail',
  methodChange: 'inventory-method-change',
  assetMonths: 'fixed-asset-months',
  deviceNotices: 'device-notices',
} as const;

/**
 * How many finished jobs each queue keeps, to look into: BullMQ keeps every one unless told, and Redis grows for ever.
 * A finished job is history only. Nothing asks Redis whether work was done: the journal has one entry per source, mails and
 * scheduled reports are claimed in Postgres first, and every other job looks for what is still to do there. A scheduler
 * knows its next run by itself.
 */
export const KEEP_COMPLETED = 100;
export const KEEP_FAILED = 1_000;

/** For jobs added from now on (the queue's default) and for those added before (the worker's). */
const KEEP_FINISHED = {
  removeOnComplete: { count: KEEP_COMPLETED },
  removeOnFail: { count: KEEP_FAILED },
};

/** Removed in one go: small, so a long history never holds Redis up. */
const CLEAR_BATCH = 1_000;

/** How often every business's stock is checked against its movements and the books (phase 4 slice 8). */
export const STOCK_RECONCILE_EVERY_MS = 60 * 60 * 1000;

/** How often days with new sales or refunds get their rollup rebuilt (phase 5 slice 2). */
export const SALES_ROLLUP_EVERY_MS = 5 * 60 * 1000;

/** How often scheduled reports that are due go out (phase 5 slice 8): times are to the quarter hour in HQ. */
export const REPORT_SCHEDULE_EVERY_MS = 60 * 1000;

/** How often online orders nobody accepted in time are expired (phase 7 slice 6; reads also expire them). */
export const ONLINE_EXPIRY_EVERY_MS = 60 * 1000;

/** How often guests' details older than 90 days are replaced on online orders (phase 7, plan §12). */
export const GUEST_RETENTION_EVERY_MS = 60 * 60 * 1000;

/** How often guests' "accepted" and "ready" e-mails are looked for (slice 9; cloud routes also kick a run). */
export const GUEST_MAIL_EVERY_MS = 30 * 1000;

/** How often changes of the inventory method are looked at: they happen once every place is counted (phase 8 slice 6). */
export const METHOD_CHANGE_EVERY_MS = 5 * 60 * 1000;

/** How often fixed assets are looked at for a month to post: due on its last day, made up when a run was missed. */
export const ASSET_MONTHS_EVERY_MS = 60 * 60 * 1000;

/** How often devices are looked at for one that went silent, or came back: HQ's bell tells of it. */
export const DEVICE_NOTICES_EVERY_MS = 60 * 1000;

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
  stockReconcile: Queue;
  salesRollup: Queue;
  reportSchedule: Queue;
  onlineExpiry: Queue;
  guestRetention: Queue;
  guestMail: Queue;
  methodChange: Queue;
  assetMonths: Queue;
  deviceNotices: Queue;
  close(): Promise<void>;
}

/**
 * Completed jobs from before there was a limit, all but the newest `KEEP_COMPLETED`: once, when the API starts, a batch at a
 * time (the worker's own limit would take them all in one step, with Redis waiting). Only the completed ones are ever
 * looked at, never a job that waits, runs or is planned. The newest one to go is found first, so two APIs that start
 * together take the same ones. Answers how many went.
 */
export async function clearOldCompleted(queue: Queue): Promise<number> {
  const [newestToGo] = await queue.getJobs(['completed'], KEEP_COMPLETED, KEEP_COMPLETED, false);
  if (!newestToGo?.finishedOn) return 0;
  let cleared = 0;
  for (;;) {
    // A second older than that one: those of the last second stay, and go with the worker's limit.
    const olderThan = Date.now() - newestToGo.finishedOn + 1_000;
    const gone = await queue.clean(olderThan, CLEAR_BATCH, 'completed');
    cleared += gone.length;
    if (gone.length < CLEAR_BATCH) return cleared;
  }
}

/**
 * BullMQ queues and workers. Phase 0: the ledger worker posts entries through LedgerService;
 * the sync worker is a stub that acknowledges batches pushed by venue relays.
 */
export function startQueues(
  redisUrl: string,
  {
    ledger,
    db,
    sendReports,
    mailGuests,
  }: {
    ledger: LedgerService;
    db: Db;
    sendReports: () => Promise<{ sent: number; problems: number }>;
    mailGuests: () => Promise<{ sent: number; failed: number }>;
  },
  log: FastifyBaseLogger,
): Queues {
  const url = new URL(redisUrl);
  const connection: ConnectionOptions = {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    db: Number(url.pathname.slice(1)) || 0,
    maxRetriesPerRequest: null,
  };
  const forQueue = { connection, defaultJobOptions: KEEP_FINISHED };
  // Each worker starts once its queue's old jobs are cleared (below).
  const forWorker = { connection, ...KEEP_FINISHED, autorun: false };

  const ledgerPosting = new Queue<LedgerPostingJob>(QUEUE_NAMES.ledgerPosting, forQueue);
  const sync = new Queue<SyncJob>(QUEUE_NAMES.sync, forQueue);
  const stockReconcile = new Queue(QUEUE_NAMES.stockReconcile, forQueue);
  // One scheduler, however many API processes start: upserting the same id keeps a single repeat.
  void stockReconcile
    .upsertJobScheduler('hourly', { every: STOCK_RECONCILE_EVERY_MS }, { name: 'reconcile' })
    .catch(() => undefined); // Redis down: reported by /health and the error handler below

  const salesRollup = new Queue(QUEUE_NAMES.salesRollup, forQueue);
  void salesRollup
    .upsertJobScheduler('every-5-min', { every: SALES_ROLLUP_EVERY_MS }, { name: 'roll' })
    .catch(() => undefined);

  const reportSchedule = new Queue(QUEUE_NAMES.reportSchedule, forQueue);
  void reportSchedule
    .upsertJobScheduler('every-min', { every: REPORT_SCHEDULE_EVERY_MS }, { name: 'send' })
    .catch(() => undefined);

  const onlineExpiry = new Queue(QUEUE_NAMES.onlineExpiry, forQueue);
  void onlineExpiry
    .upsertJobScheduler('every-min', { every: ONLINE_EXPIRY_EVERY_MS }, { name: 'expire' })
    .catch(() => undefined);
  const guestRetention = new Queue(QUEUE_NAMES.guestRetention, forQueue);
  void guestRetention
    .upsertJobScheduler('hourly', { every: GUEST_RETENTION_EVERY_MS }, { name: 'anonymise' })
    .catch(() => undefined);

  const guestMail = new Queue(QUEUE_NAMES.guestMail, forQueue);
  void guestMail
    .upsertJobScheduler('every-30-s', { every: GUEST_MAIL_EVERY_MS }, { name: 'mail' })
    .catch(() => undefined);

  const methodChange = new Queue(QUEUE_NAMES.methodChange, forQueue);
  void methodChange
    .upsertJobScheduler('every-5-min', { every: METHOD_CHANGE_EVERY_MS }, { name: 'apply' })
    .catch(() => undefined);

  const assetMonths = new Queue(QUEUE_NAMES.assetMonths, forQueue);
  void assetMonths
    .upsertJobScheduler('hourly', { every: ASSET_MONTHS_EVERY_MS }, { name: 'post' })
    .catch(() => undefined);

  const deviceNotices = new Queue(QUEUE_NAMES.deviceNotices, forQueue);
  void deviceNotices
    .upsertJobScheduler('every-min', { every: DEVICE_NOTICES_EVERY_MS }, { name: 'note' })
    .catch(() => undefined);

  const workers = [
    new Worker<LedgerPostingJob>(
      QUEUE_NAMES.ledgerPosting,
      async (job) => {
        const entry = await ledger.postEntry(job.data.orgId, job.data.draft);
        return { entryId: entry.id };
      },
      { ...forWorker, concurrency: 4 },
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
      forWorker,
    ),
    new Worker(
      QUEUE_NAMES.stockReconcile,
      async () => {
        const result = await reconcileEveryBusiness(db);
        if (result.failed > 0) log.warn(result, 'stock reconciliation found differences');
        return result;
      },
      forWorker,
    ),
    new Worker(QUEUE_NAMES.salesRollup, async () => rollStaleDays(db), forWorker),
    new Worker(
      QUEUE_NAMES.reportSchedule,
      async () => {
        const result = await sendReports();
        if (result.problems > 0) log.warn(result, 'some scheduled reports did not reach everyone');
        return result;
      },
      forWorker,
    ),
    new Worker(QUEUE_NAMES.onlineExpiry, async () => expireEveryOrg(db), forWorker),
    new Worker(QUEUE_NAMES.guestRetention, async () => anonymiseEveryOrg(db), forWorker),
    new Worker(QUEUE_NAMES.guestMail, async () => mailGuests(), forWorker),
    new Worker(
      QUEUE_NAMES.methodChange,
      async () => {
        const result = await applyDueMethodChanges(db, ledger);
        if (result.failed > 0) log.warn(result, 'a change of the inventory method failed');
        return result;
      },
      forWorker,
    ),
    new Worker(
      QUEUE_NAMES.assetMonths,
      async () => {
        const result = await postEveryMonth(db, ledger);
        if (result.failed > 0) log.warn(result, 'depreciation of some fixed assets was not posted');
        return result;
      },
      forWorker,
    ),
    new Worker(QUEUE_NAMES.deviceNotices, async () => noteEveryDevice(db), forWorker),
  ];

  // Redis being down is reported by /health; log each distinct error once instead of flooding.
  let lastError = '';
  const onError = (err: Error) => {
    if (err.message !== lastError) log.warn({ err: err.message }, 'queue connection error');
    lastError = err.message;
  };
  const queues: Queue[] = [
    ledgerPosting,
    sync,
    stockReconcile,
    salesRollup,
    reportSchedule,
    onlineExpiry,
    guestRetention,
    guestMail,
    methodChange,
    assetMonths,
    deviceNotices,
  ];
  for (const queue of queues) queue.on('error', onError);
  for (const w of workers) w.on('error', onError);
  for (const w of workers) {
    w.on('failed', (job, err) =>
      log.error({ queue: w.name, jobId: job?.id, err: err.message }, 'job failed'),
    );
  }

  for (const w of workers) {
    const queue = queues.find((q) => q.name === w.name)!;
    void clearOldCompleted(queue)
      .then((cleared) => {
        if (cleared > 0) log.info({ queue: queue.name, cleared }, 'old finished jobs cleared');
      })
      .catch(onError) // the jobs themselves matter more: the worker starts anyway
      .then(() => w.run())
      .catch(onError);
  }

  return {
    ledgerPosting,
    sync,
    stockReconcile,
    salesRollup,
    reportSchedule,
    onlineExpiry,
    guestRetention,
    guestMail,
    methodChange,
    assetMonths,
    deviceNotices,
    async close() {
      await Promise.allSettled([...workers.map((w) => w.close()), ...queues.map((q) => q.close())]);
    },
  };
}
