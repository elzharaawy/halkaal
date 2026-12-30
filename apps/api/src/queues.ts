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
    maxRetriesPerRequest: null,
  };

  const ledgerPosting = new Queue<LedgerPostingJob>(QUEUE_NAMES.ledgerPosting, { connection });
  const sync = new Queue<SyncJob>(QUEUE_NAMES.sync, { connection });
  const stockReconcile = new Queue(QUEUE_NAMES.stockReconcile, { connection });
  // One scheduler, however many API processes start: upserting the same id keeps a single repeat.
  void stockReconcile
    .upsertJobScheduler('hourly', { every: STOCK_RECONCILE_EVERY_MS }, { name: 'reconcile' })
    .catch(() => undefined); // Redis down: reported by /health and the error handler below

  const salesRollup = new Queue(QUEUE_NAMES.salesRollup, { connection });
  void salesRollup
    .upsertJobScheduler('every-5-min', { every: SALES_ROLLUP_EVERY_MS }, { name: 'roll' })
    .catch(() => undefined);

  const reportSchedule = new Queue(QUEUE_NAMES.reportSchedule, { connection });
  void reportSchedule
    .upsertJobScheduler('every-min', { every: REPORT_SCHEDULE_EVERY_MS }, { name: 'send' })
    .catch(() => undefined);

  const onlineExpiry = new Queue(QUEUE_NAMES.onlineExpiry, { connection });
  void onlineExpiry
    .upsertJobScheduler('every-min', { every: ONLINE_EXPIRY_EVERY_MS }, { name: 'expire' })
    .catch(() => undefined);
  const guestRetention = new Queue(QUEUE_NAMES.guestRetention, { connection });
  void guestRetention
    .upsertJobScheduler('hourly', { every: GUEST_RETENTION_EVERY_MS }, { name: 'anonymise' })
    .catch(() => undefined);

  const guestMail = new Queue(QUEUE_NAMES.guestMail, { connection });
  void guestMail
    .upsertJobScheduler('every-30-s', { every: GUEST_MAIL_EVERY_MS }, { name: 'mail' })
    .catch(() => undefined);

  const methodChange = new Queue(QUEUE_NAMES.methodChange, { connection });
  void methodChange
    .upsertJobScheduler('every-5-min', { every: METHOD_CHANGE_EVERY_MS }, { name: 'apply' })
    .catch(() => undefined);

  const assetMonths = new Queue(QUEUE_NAMES.assetMonths, { connection });
  void assetMonths
    .upsertJobScheduler('hourly', { every: ASSET_MONTHS_EVERY_MS }, { name: 'post' })
    .catch(() => undefined);

  const deviceNotices = new Queue(QUEUE_NAMES.deviceNotices, { connection });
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
    new Worker(
      QUEUE_NAMES.stockReconcile,
      async () => {
        const result = await reconcileEveryBusiness(db);
        if (result.failed > 0) log.warn(result, 'stock reconciliation found differences');
        return result;
      },
      { connection },
    ),
    new Worker(QUEUE_NAMES.salesRollup, async () => rollStaleDays(db), { connection }),
    new Worker(
      QUEUE_NAMES.reportSchedule,
      async () => {
        const result = await sendReports();
        if (result.problems > 0) log.warn(result, 'some scheduled reports did not reach everyone');
        return result;
      },
      { connection },
    ),
    new Worker(QUEUE_NAMES.onlineExpiry, async () => expireEveryOrg(db), { connection }),
    new Worker(QUEUE_NAMES.guestRetention, async () => anonymiseEveryOrg(db), { connection }),
    new Worker(QUEUE_NAMES.guestMail, async () => mailGuests(), { connection }),
    new Worker(
      QUEUE_NAMES.methodChange,
      async () => {
        const result = await applyDueMethodChanges(db, ledger);
        if (result.failed > 0) log.warn(result, 'a change of the inventory method failed');
        return result;
      },
      { connection },
    ),
    new Worker(
      QUEUE_NAMES.assetMonths,
      async () => {
        const result = await postEveryMonth(db, ledger);
        if (result.failed > 0) log.warn(result, 'depreciation of some fixed assets was not posted');
        return result;
      },
      { connection },
    ),
    new Worker(QUEUE_NAMES.deviceNotices, async () => noteEveryDevice(db), { connection }),
  ];

  // Redis being down is reported by /health; log each distinct error once instead of flooding.
  let lastError = '';
  const onError = (err: Error) => {
    if (err.message !== lastError) log.warn({ err: err.message }, 'queue connection error');
    lastError = err.message;
  };
  ledgerPosting.on('error', onError);
  sync.on('error', onError);
  stockReconcile.on('error', onError);
  salesRollup.on('error', onError);
  reportSchedule.on('error', onError);
  onlineExpiry.on('error', onError);
  guestRetention.on('error', onError);
  guestMail.on('error', onError);
  methodChange.on('error', onError);
  assetMonths.on('error', onError);
  deviceNotices.on('error', onError);
  for (const w of workers) w.on('error', onError);
  for (const w of workers) {
    w.on('failed', (job, err) =>
      log.error({ queue: w.name, jobId: job?.id, err: err.message }, 'job failed'),
    );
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
      await Promise.allSettled([
        ...workers.map((w) => w.close()),
        ledgerPosting.close(),
        sync.close(),
        stockReconcile.close(),
        salesRollup.close(),
        reportSchedule.close(),
        onlineExpiry.close(),
        guestRetention.close(),
        guestMail.close(),
        methodChange.close(),
        assetMonths.close(),
        deviceNotices.close(),
      ]);
    },
  };
}
