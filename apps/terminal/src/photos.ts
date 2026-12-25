import type { PosMenu } from '@tably/domain';
import { useEffect, useSyncExternalStore } from 'react';
import { deviceToken } from './api';
import { localDb, type TerminalDb } from './local-db';

/*
 * Menu photos (and the receipt logo) on the tablet. The order screen never waits for one: a card shows its icon until the
 * picture is here. Each is fetched once, small and in the background, and kept in IndexedDB, so the menu has its photos
 * with the Relay or the internet out of reach. A changed photo has a new id, so nothing is ever asked for twice.
 */

type Kind = 'menu' | 'logo';
interface Picture {
  type: string;
  data: ArrayBuffer;
}

/** At a time: orders share the tablet's connection. */
const AT_ONCE = 2;
/** Before asking again for one that could not be had. */
const RETRY_MS = 60_000;

export class PhotoCache {
  private readonly urls = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly failedAt = new Map<string, number>();
  private readonly underway = new Set<string>();
  private queue: { id: string; kind: Kind }[] = [];
  private running = 0;

  constructor(
    private readonly db: TerminalDb,
    /** Null: there is no such photo (any more). Throws when it could not be asked for. */
    private readonly download: (id: string, kind: Kind) => Promise<Picture | null>,
  ) {}

  get = (id: string | null | undefined): string | null => (id && this.urls.get(id)) || null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** The menu on screen: get its photos, and forget those of items no longer on it. */
  async menu(menu: PosMenu): Promise<void> {
    const ids = menu.categories.flatMap((c) => c.items.flatMap((i) => i.photoId ?? []));
    await this.want(ids, 'menu');
    await this.keepOnly(ids, 'menu');
  }

  async logo(id: string): Promise<void> {
    await this.want([id], 'logo');
    await this.keepOnly([id], 'logo');
  }

  private async want(ids: string[], kind: Kind): Promise<void> {
    const now = Date.now();
    const missing = [...new Set(ids)].filter(
      (id) =>
        !this.urls.has(id) &&
        !this.underway.has(id) &&
        now - (this.failedAt.get(id) ?? -Infinity) >= RETRY_MS,
    );
    if (missing.length === 0) return;
    for (const id of missing) this.underway.add(id);
    const kept = await this.db.photos.bulkGet(missing).catch(() => []);
    missing.forEach((id, i) => {
      const p = kept[i];
      if (p) {
        this.show(id, p);
        this.underway.delete(id);
      } else this.queue.push({ id, kind });
    });
    if (kept.some(Boolean)) this.changed();
    this.next();
  }

  private next(): void {
    while (this.running < AT_ONCE && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.running += 1;
      void this.fetchOne(job).finally(() => {
        this.running -= 1;
        this.underway.delete(job.id);
        this.next();
      });
    }
  }

  private async fetchOne({ id, kind }: { id: string; kind: Kind }): Promise<void> {
    try {
      const p = await this.download(id, kind);
      if (!p) {
        this.failedAt.set(id, Date.now());
        return;
      }
      this.show(id, p);
      this.changed();
      // A full tablet still shows it until the app closes.
      await this.db.photos.put({ id, kind, ...p }).catch(() => undefined);
    } catch {
      this.failedAt.set(id, Date.now());
    }
  }

  private show(id: string, p: Picture): void {
    this.urls.set(id, URL.createObjectURL(new Blob([p.data], { type: p.type })));
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  private async keepOnly(ids: string[], kind: Kind): Promise<void> {
    const old = await this.db.photos
      .where('kind')
      .equals(kind)
      .primaryKeys()
      .then((all) => all.filter((id) => !ids.includes(id)))
      .catch(() => []);
    if (old.length === 0) return;
    for (const id of old) {
      const url = this.urls.get(id);
      this.urls.delete(id);
      if (url) URL.revokeObjectURL(url);
    }
    await this.db.photos.bulkDelete(old).catch(() => undefined);
    this.changed();
  }
}

/** Not through `request()`: a slow or missing picture says nothing about whether orders can be taken. */
async function download(id: string, kind: Kind): Promise<Picture | null> {
  const base = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`;
  const res = await fetch(`${base}/photos/${id}?size=${kind === 'logo' ? 'full' : 'thumb'}`, {
    headers: { 'x-device-token': deviceToken.get() ?? '' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Photo ${res.status}`);
  return { type: res.headers.get('content-type') ?? 'image/webp', data: await res.arrayBuffer() };
}

export const photos = new PhotoCache(localDb, download);

/** Its address once it is on the tablet; null until then. */
export const usePhoto = (id: string | null | undefined): string | null =>
  useSyncExternalStore(photos.subscribe, () => photos.get(id));

/** The receipt logo, fetched the first time a receipt with it is shown. */
export function useLogo(id: string | null | undefined): string | null {
  useEffect(() => {
    if (id) void photos.logo(id);
  }, [id]);
  return usePhoto(id);
}
