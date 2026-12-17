import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import type { Db } from './db';

export type CheckResult = { status: 'ok' | 'down'; latencyMs?: number; error?: string };

async function timed(fn: () => Promise<unknown>, timeoutMs = 2_000): Promise<CheckResult> {
  const start = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
    return { status: 'ok', latencyMs: Math.round(performance.now() - start) };
  } catch (err) {
    return { status: 'down', error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export class HealthChecker {
  private readonly redis: Redis;

  constructor(
    private readonly db: Db,
    redisUrl: string,
  ) {
    this.redis = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 1_000, 10_000),
    });
    this.redis.on('error', () => {}); // surfaced through the check result instead
  }

  async check(): Promise<Record<string, CheckResult>> {
    const [database, redis] = await Promise.all([
      timed(() => this.db.execute(sql`select 1`)),
      timed(async () => {
        if (this.redis.status === 'wait' || this.redis.status === 'end') await this.redis.connect();
        await this.redis.ping();
      }),
    ]);
    return { database, redis };
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}
