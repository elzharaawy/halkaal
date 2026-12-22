import type { PublicMenu, PublicStorefront } from '@tably/domain';

/** The API, reached from the storefront's server only (the browser never talks to it directly). */
const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';

export async function publicApi<T>(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`${API_URL}/api/v1/public${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  const data = (await res.json().catch(() => null)) as T | null;
  return { status: res.status, data: res.ok ? data : null };
}

export async function loadStorefront(slug: string) {
  const enc = encodeURIComponent(slug);
  const [store, menu] = await Promise.all([
    publicApi<PublicStorefront>(`/storefronts/${enc}`),
    publicApi<PublicMenu>(`/storefronts/${enc}/menu`),
  ]);
  if (!store.data || !menu.data) return null;
  return { store: store.data, menu: menu.data };
}
