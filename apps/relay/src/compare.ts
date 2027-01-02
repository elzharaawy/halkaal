import type { RelayCompare, RelayNews } from '@tably/domain';
import type { RelayCompared } from '@tably/pos-core';
import type { FastifyBaseLogger } from 'fastify';
import { CloudError } from './cloud';
import { concerned, settle, toCompare } from './holds';
import { getMeta, setMeta } from './meta';
import type { Store } from './store';

/** Asks of 50 bills each in one run: a PC with years of bills must not hold up the sync. The next run goes on. */
const PARTS_PER_RUN = 20;
/** Something here is in the way of what Tably has (a change that is not sent yet): asked again after this. */
const AGAIN_MS = 30_000;

export const NEWS_MARK = 'news_mark';
export const NEWS_AT = 'news_at';

/** Signed calls to the cloud (`POST /relay/compare`, `GET /relay/news`). */
export interface CompareCloud {
  compare(asked: RelayCompare): Promise<RelayCompared>;
  news(since: string | null): Promise<RelayNews>;
}

type Tenant = Parameters<Store['write']>[0];

/**
 * Keeps this Relay's records the same as Tably's where something else changed them (docs/relay-plan.md §8.9): what the PC kept
 * from before it was paired again, and what came in from the Relay before it, or from HQ, while it runs. After each upload. The
 * cloud is asked outside the transaction, and each answer is taken in as a whole.
 */
export class Comparing {
  cloud: CompareCloud | null = null;
  private again = 0;

  constructor(
    private readonly store: Store,
    private readonly log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
    private readonly tenant: () => Tenant | null,
  ) {}

  async run(mark: string | null): Promise<void> {
    try {
      await this.old();
      if (mark) await this.news(mark);
    } catch (err) {
      // The cloud did not answer: the line is down. A refusal is tried again with the next upload.
      if (!(err instanceof CloudError)) throw err;
      this.log.warn({ err }, 'could not compare the bills of this PC with Tably');
    }
  }

  private async take(asked: RelayCompare): Promise<string[]> {
    const answer = await this.cloud!.compare(asked);
    return this.store.write(this.tenant()!, (w) => settle(w.db, asked, answer), {
      command: false,
    });
  }

  /** What is set aside since this PC was paired again, newest first. */
  private async old(): Promise<void> {
    const asked = new Set<string>();
    for (let i = 0; i < PARTS_PER_RUN; i++) {
      const tenant = this.tenant();
      if (!tenant || !this.cloud) return;
      const part = await this.store.read((db) => toCompare(db, tenant.locationId, asked));
      if (!part) break;
      for (const id of [...part.orderIds, ...part.shiftIds, ...part.timeEntryIds]) asked.add(id);
      await this.take(part);
    }
    if (asked.size) this.log.info({ records: asked.size }, 'compared old bills with Tably');
  }

  /** What somebody else changed since the last time, when there is anything. */
  private async news(mark: string): Promise<void> {
    if (!this.cloud || !this.tenant() || Date.now() < this.again) return;
    const [last, since] = await this.store.read(async (db) => [
      await getMeta(db, NEWS_MARK),
      await getMeta(db, NEWS_AT),
    ]);
    if (last === mark) return;
    const news = await this.cloud.news(since);
    let later = 0;
    for (const part of await this.store.read((db) => concerned(db, news)))
      later += (await this.take(part)).length;
    if (later) {
      this.again = Date.now() + AGAIN_MS;
      return;
    }
    await this.store.write(
      this.tenant()!,
      async (w) => {
        await setMeta(w.db, NEWS_MARK, mark);
        await setMeta(w.db, NEWS_AT, news.at);
      },
      { command: false },
    );
  }
}
