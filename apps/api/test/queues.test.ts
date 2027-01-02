import { newId } from '@tably/domain';
import type { FastifyBaseLogger } from 'fastify';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db';
import type { LedgerService } from '../src/ledger/ledger-service';
import {
  clearOldCompleted,
  KEEP_COMPLETED,
  KEEP_FAILED,
  QUEUE_NAMES,
  startQueues,
  type LedgerPostingJob,
  type Queues,
} from '../src/queues';

/** A Redis database of its own: never the queues of a running API (those are in 0). */
const url = new URL(process.env.REDIS_URL!);
url.pathname = '/15';
const connection: ConnectionOptions = {
  host: url.hostname,
  port: Number(url.port),
  db: 15,
  maxRetriesPerRequest: null,
};

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
/** No job of these tests may reach a database: the scheduled ones fail, which is as good for counting them. */
const db = {} as Db;
const ledger = {
  postEntry: async (orgId: string) => {
    if (orgId === 'fails') throw new Error('refused');
    return { id: newId() };
  },
} as unknown as LedgerService;

function start(): Queues {
  return startQueues(
    url.href,
    {
      ledger,
      db,
      sendReports: async () => ({ sent: 0, problems: 0 }),
      mailGuests: async () => ({ sent: 0, failed: 0 }),
    },
    log as unknown as FastifyBaseLogger,
  );
}

const jobs = (count: number, orgId: string) =>
  Array.from({ length: count }, () => ({
    name: 'post',
    data: { orgId } as LedgerPostingJob,
  }));

describe('finished background jobs', () => {
  let redis: Redis;
  let running: { close(): Promise<unknown> }[] = [];
  const closeLater = <T extends { close(): Promise<unknown> }>(x: T): T => {
    running.push(x);
    return x;
  };

  /** As if the finished jobs had finished over some time, two seconds apart, and not all in the same second. */
  const spread = async (name: string) => {
    const ids = await redis.zrange(`bull:${name}:completed`, 0, -1);
    const now = Date.now();
    const pipe = redis.pipeline();
    for (const [i, id] of ids.entries()) {
      const at = now - (ids.length - i) * 2_000;
      pipe.zadd(`bull:${name}:completed`, at, id);
      pipe.hset(`bull:${name}:${id}`, 'finishedOn', at);
    }
    await pipe.exec();
  };

  beforeAll(() => {
    redis = new Redis(url.href);
  });
  beforeEach(() => redis.flushdb());
  afterEach(async () => {
    await Promise.allSettled(running.map((r) => r.close()));
    running = [];
  });
  afterAll(async () => {
    await redis.flushdb();
    redis.disconnect();
  });

  it('are kept up to the limit: the newest 100 completed and 1,000 failed', async () => {
    const queues = closeLater(start());
    await queues.ledgerPosting.addBulk([
      ...jobs(KEEP_COMPLETED + 30, 'works'),
      ...jobs(KEEP_FAILED + 30, 'fails'),
    ]);
    await vi.waitFor(
      async () =>
        expect(
          await queues.ledgerPosting.getJobCounts(
            'waiting',
            'active',
            'delayed',
            'completed',
            'failed',
          ),
        ).toEqual({
          waiting: 0,
          active: 0,
          delayed: 0,
          completed: KEEP_COMPLETED,
          failed: KEEP_FAILED,
        }),
      { timeout: 25_000, interval: 100 },
    );
  });

  it('from before are cleared at the start, and no job that waits, runs or is planned', async () => {
    const old = closeLater(new Queue(QUEUE_NAMES.ledgerPosting, { connection }));
    await old.addBulk(jobs(2_350, 'works'));
    const before = new Worker(QUEUE_NAMES.ledgerPosting, async () => 'done', {
      connection,
      concurrency: 50,
    });
    await vi.waitFor(async () => expect(await old.getCompletedCount()).toBe(2_350), {
      timeout: 25_000,
      interval: 100,
    });
    await before.close();
    await spread(QUEUE_NAMES.ledgerPosting);
    const newest = await redis.zrevrange('bull:ledger-posting:completed', 0, KEEP_COMPLETED - 1);

    // One that another API is working on, some that wait and some for later. The queue stands still, so they stay.
    await old.add('post', { orgId: 'works' });
    const other = closeLater(
      new Worker(QUEUE_NAMES.ledgerPosting, null, { connection, lockDuration: 120_000 }),
    );
    const active = await other.getNextJob('another-api');
    expect(active).toBeDefined();
    await old.pause();
    await old.addBulk(jobs(7, 'works'));
    await old.add('post', { orgId: 'works' }, { delay: 3_600_000 });

    const queues = closeLater(start());
    await vi.waitFor(
      async () => expect(await old.getCompletedCount()).toBeLessThanOrEqual(KEEP_COMPLETED + 1),
      { timeout: 25_000, interval: 50 },
    );
    expect(await old.getJobCounts('waiting', 'active', 'delayed')).toEqual({
      waiting: 7,
      active: 1,
      delayed: 1,
    });
    expect(await active!.getState()).toBe('active');
    // The newest hundred are all still there.
    const left = await redis.zrevrange('bull:ledger-posting:completed', 0, -1);
    expect(left.slice(0, KEEP_COMPLETED)).toEqual(newest);

    // What waited is done afterwards, and only then: nothing was lost.
    await queues.ledgerPosting.resume();
    await vi.waitFor(async () => expect(await old.getWaitingCount()).toBe(0), {
      timeout: 25_000,
      interval: 50,
    });
    await vi.waitFor(async () => expect(await old.getCompletedCount()).toBe(KEEP_COMPLETED), {
      timeout: 25_000,
      interval: 50,
    });
    expect(await old.getDelayedCount()).toBe(1);
  });

  it('are cleared once: a second start, or two at the same time, take nothing more', async () => {
    const old = closeLater(new Queue(QUEUE_NAMES.sync, { connection }));
    await old.addBulk(Array.from({ length: 300 }, () => ({ name: 'sync', data: {} })));
    const before = new Worker(QUEUE_NAMES.sync, async () => 'done', { connection });
    await vi.waitFor(async () => expect(await old.getCompletedCount()).toBe(300), {
      timeout: 25_000,
      interval: 50,
    });
    await before.close();
    await spread(QUEUE_NAMES.sync);

    const [a, b] = await Promise.all([clearOldCompleted(old), clearOldCompleted(old)]);
    expect(a + b).toBeGreaterThanOrEqual(199);
    // The newest one to go may stay until the next job is done: never fewer than the limit.
    expect(await old.getCompletedCount()).toBeGreaterThanOrEqual(KEEP_COMPLETED);
    expect(await old.getCompletedCount()).toBeLessThanOrEqual(KEEP_COMPLETED + 1);
    await clearOldCompleted(old);
    expect(await old.getCompletedCount()).toBeGreaterThanOrEqual(KEEP_COMPLETED);
  });

  it('of the schedulers are limited too, and each scheduler stays one', async () => {
    const scheduled = Object.values(QUEUE_NAMES).filter(
      (name) => name !== QUEUE_NAMES.ledgerPosting && name !== QUEUE_NAMES.sync,
    );
    for (let time = 0; time < 2; time++) {
      const queues = start();
      for (const name of scheduled) {
        const queue = Object.values(queues).find(
          (q): q is Queue => q instanceof Queue && q.name === name,
        )!;
        await vi.waitFor(async () => {
          expect(await queue.getJobSchedulersCount()).toBe(1);
          const planned = await queue.getDelayed();
          expect(planned).toHaveLength(1);
          expect(planned[0]!.opts.removeOnComplete).toEqual({ count: KEEP_COMPLETED });
          expect(planned[0]!.opts.removeOnFail).toEqual({ count: KEEP_FAILED });
        });
      }
      await queues.close();
    }
  });
});
