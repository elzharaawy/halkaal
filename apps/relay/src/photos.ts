import { schema } from '@tably/db/sqlite';
import type { RelaySnapshot } from '@tably/domain';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RelayError } from './auth';
import { CloudError, type CloudClient, type RelayKeys } from './cloud';
import { parse } from './parse';
import type { Store } from './store';

const { photos } = schema;

/** Downloads per cloud check: a new menu's pictures come in over a few checks and hold nothing else up. */
const PER_ROUND = 40;

/** The pictures the HQ copy names: the items' and the receipt logo. */
function wantedOf(snapshot: RelaySnapshot): string[] {
  const ids = snapshot.menu.categories.flatMap((c) => c.items.map((i) => i.photoId));
  return [...new Set([...ids, snapshot.receipt?.logoPhotoId])].filter((x): x is string => !!x);
}

/**
 * Menu photos on the Relay: fetched once each from the cloud, kept in SQLite and handed to the tablets, so they show
 * with the internet down. A picture that cannot be had is left out (the card shows its icon) and tried again later.
 */
export class PhotoStore {
  /** Not in the cloud (any more): not asked for again until the copy changes or the Relay restarts. */
  private readonly missing = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
  ) {}

  /** Get what the copy names and is not here, drop what it no longer names. Never throws. */
  async sync(
    snapshot: RelaySnapshot | null,
    cloud: CloudClient,
    signedBy: { keys: RelayKeys; credential: string },
  ): Promise<number> {
    if (!snapshot) return 0;
    let got = 0;
    try {
      const wanted = wantedOf(snapshot);
      const have = (await this.store.read((db) => db.select({ id: photos.id }).from(photos))).map(
        (p) => p.id,
      );
      const old = have.filter((id) => !wanted.includes(id));
      if (old.length)
        await this.store.read((db) => db.delete(photos).where(inArray(photos.id, old)));
      const need = wanted.filter((id) => !have.includes(id) && !this.missing.has(id));
      for (const id of need.slice(0, PER_ROUND)) {
        try {
          const bytes = await cloud.download(`/relay/photos/${id}`, signedBy, 15_000);
          await this.store.read((db) =>
            db
              .insert(photos)
              .values({ id, contentType: typeOf(bytes), data: bytes.toString('base64') })
              .onConflictDoNothing(),
          );
          got += 1;
        } catch (err) {
          // Replaced since the copy was made: the next copy names the new one.
          if (!(err instanceof CloudError && err.status === 404)) throw err;
          this.missing.add(id);
        }
      }
    } catch (err) {
      this.log.warn({ err }, 'could not get every menu photo: trying again later');
    }
    if (got) this.log.info({ photos: got }, 'menu photos downloaded');
    return got;
  }

  async get(id: string) {
    const [p] = await this.store.read((db) => db.select().from(photos).where(eq(photos.id, id)));
    return p ?? null;
  }
}

const typeOf = (b: Buffer) => (b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : 'image/webp');

/** The cloud's `GET /photos/:id` on the LAN (every size is the one kept here). */
export function registerPhotoRoutes(app: FastifyInstance, photosOf: PhotoStore) {
  app.get('/api/v1/photos/:id', async (req, reply) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const p = await photosOf.get(id);
    if (!p) throw new RelayError(404, 'NOT_FOUND', 'No such photo');
    return reply
      .type(p.contentType)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .send(Buffer.from(p.data, 'base64'));
  });
}
