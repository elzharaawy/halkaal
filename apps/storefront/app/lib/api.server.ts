import type { PublicMenu, PublicStorefront } from '@tably/domain';

/** The API, reached from the storefront's server only (the browser never talks to it directly). */
const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';

export async function publicApi<T>(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; data: T | null; error?: string; code?: string }> {
  const res = await fetch(`${API_URL}/api/v1/public${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  const body = (await res.json().catch(() => null)) as unknown;
  if (res.ok) return { status: res.status, data: body as T };
  const e = (body as { error?: { message?: unknown; code?: unknown } } | null)?.error;
  return {
    status: res.status,
    data: null,
    error: typeof e?.message === 'string' ? e.message : undefined,
    code: typeof e?.code === 'string' ? e.code : undefined,
  };
}

/** Cloudflare Turnstile's site key (public), or null: the API then runs its fake check (never in production). */
export const humanSiteKey = (): string | null => process.env.TURNSTILE_SITE_KEY || null;

export async function loadStorefront(slug: string) {
  const enc = encodeURIComponent(slug);
  const [store, menu] = await Promise.all([
    publicApi<PublicStorefront>(`/storefronts/${enc}`),
    publicApi<PublicMenu>(`/storefronts/${enc}/menu`),
  ]);
  if (!store.data || !menu.data) return null;
  return { store: store.data, menu: menu.data };
}

type Storefront = Awaited<ReturnType<typeof loadStorefront>>;
const shared = new Map<string, { at: number; found: Promise<Storefront> }>();
const SHARED_MS = 10_000;

/**
 * The same for pages already open, which ask every 30 s: guests of one storefront share one read for 10 s. The API's
 * limit of reads per minute counts this server as one guest, so sixty open menus asking by themselves would use it up
 * and new guests would get an error.
 */
export function sharedStorefront(slug: string): Promise<Storefront> {
  const now = Date.now();
  const kept = shared.get(slug);
  if (kept && now - kept.at < SHARED_MS) return kept.found;
  // Old ones go here, so made-up addresses do not pile up.
  for (const [key, { at }] of shared) if (now - at >= SHARED_MS) shared.delete(key);
  const found = loadStorefront(slug);
  shared.set(slug, { at: now, found });
  found.catch(() => shared.delete(slug));
  return found;
}

interface Photo {
  type: string;
  data: ArrayBuffer;
}
/** The photos guests looked at last: a busy menu asks the API for each about once in ten minutes, not once a guest. */
const photos = new Map<string, { at: number; photo: Photo }>();
const PHOTO_KEEP_MS = 10 * 60_000;
/** About 40 MB at most: photos are at most a few hundred KB. */
const PHOTOS_KEPT = 200;

export async function publicPhoto(
  slug: string,
  id: string,
  size: 'thumb' | 'full',
): Promise<Photo | null> {
  const path = `/storefronts/${encodeURIComponent(slug)}/photos/${id}?size=${size}`;
  const kept = photos.get(path);
  if (kept && Date.now() - kept.at < PHOTO_KEEP_MS) return kept.photo;
  photos.delete(path);
  const res = await fetch(`${API_URL}/api/v1/public${path}`);
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.startsWith('image/')) {
    await res.body?.cancel();
    return null;
  }
  const photo = { type, data: await res.arrayBuffer() };
  photos.set(path, { at: Date.now(), photo });
  // The first key is the oldest one kept.
  if (photos.size > PHOTOS_KEPT) photos.delete(photos.keys().next().value!);
  return photo;
}
