import { PHOTO_CACHE, type AuthTokens } from '@tably/domain';
import {
  createContext,
  redirect,
  type MiddlewareFunction,
  type RouterContextProvider,
} from 'react-router';
import { apiUrl } from './env.server';
import { clearAuth, readAuth, writeAuth, type AuthState } from './session.server';

/** Per-request holder for the signed-in state. Middleware writes the cookie if `dirty`. */
interface AuthHolder {
  state: AuthState;
  dirty: boolean;
}
const authContext = createContext<AuthHolder>();
export type Ctx = Readonly<RouterContextProvider>;

export const authFromTokens = (t: AuthTokens): AuthState => ({
  accessToken: t.accessToken,
  refreshToken: t.refreshToken,
  expiresAt: Date.now() + t.accessTokenExpiresIn * 1000,
  orgId: t.orgId,
  organisations: t.organisations,
});

/** Replace the signed-in state (e.g. after switching organisation); the cookie is rewritten. */
export function setAuth(context: Ctx, state: AuthState): void {
  const holder = context.get(authContext);
  holder.state = state;
  holder.dirty = true;
}

export const getAuth = (context: Ctx): AuthState => context.get(authContext).state;

// Concurrent requests that notice an expiring token must share ONE refresh: the API rotates refresh
// tokens and treats a second use of the same token as theft.
const refreshing = new Map<string, Promise<AuthState>>();

function refreshOnce(state: AuthState): Promise<AuthState> {
  let pending = refreshing.get(state.refreshToken);
  if (!pending) {
    pending = (async () => {
      const res = await fetch(`${apiUrl}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: state.refreshToken }),
      });
      if (!res.ok) throw new Error(`refresh failed (${res.status})`);
      return authFromTokens((await res.json()) as AuthTokens);
    })();
    refreshing.set(state.refreshToken, pending);
    setTimeout(() => refreshing.delete(state.refreshToken), 30_000).unref();
  }
  return pending;
}

const signInUrl = (request: Request): string => {
  const url = new URL(request.url);
  const next = url.pathname + url.search;
  return next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`;
};

const isPhoto = (request: Request, response: Response) =>
  new URL(request.url).pathname.startsWith('/photos/') &&
  (response.headers.get('content-type') ?? '').startsWith('image/');

/** Route middleware for every signed-in page: load the session, refresh tokens when they are close to expiry. */
export const requireSignIn: MiddlewareFunction<Response> = async ({ request, context }, next) => {
  const saved = await readAuth(request);
  if (!saved) throw redirect(signInUrl(request));

  const holder: AuthHolder = { state: saved, dirty: false };
  if (saved.expiresAt - Date.now() < 60_000) {
    try {
      holder.state = await refreshOnce(saved);
      holder.dirty = true;
    } catch {
      throw redirect(signInUrl(request), { headers: { 'Set-Cookie': await clearAuth() } });
    }
  }
  context.set(authContext, holder);

  const response = await next();
  if (holder.dirty) response.headers.append('Set-Cookie', await writeAuth(holder.state));
  // Signed-in pages hold the business's data (staff, money, guests' names and phones): never kept by any cache.
  // Pictures aside: their address changes with them, and a page of a menu shows dozens.
  const kept = !holder.dirty && response.ok && isPhoto(request, response);
  response.headers.set('Cache-Control', kept ? PHOTO_CACHE : 'private, no-store');
  return response;
};

/** Turn the API's error body into one readable message (validation errors list what was wrong). */
function readError(
  json: unknown,
  fallback: string,
): { code: string; message: string; details?: unknown } {
  const e = (json as { error?: { code: string; message: string; details?: unknown } } | null)
    ?.error;
  if (!e) return { code: 'ERROR', message: fallback };
  if (e.code === 'VALIDATION_ERROR' && Array.isArray(e.details)) {
    const issues = e.details
      .map((d) => (d as { message?: string }).message)
      .filter((m): m is string => Boolean(m))
      .slice(0, 2);
    if (issues.length > 0) return { code: e.code, message: issues.join('. ') };
  }
  return { code: e.code, message: e.message, details: e.details };
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T;
  error: { code: string; message: string; details?: unknown } | null;
}

interface ApiInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | null | undefined>;
}

/** Call the Tably API as the signed-in user. Never throws on HTTP errors. */
export async function api<T = unknown>(
  context: Ctx,
  path: string,
  init: ApiInit = {},
): Promise<ApiResult<T>> {
  const url = new URL(`${apiUrl}/api/v1${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) if (v) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${getAuth(context).accessToken}`,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  const error = res.ok ? null : readError(json, res.statusText);
  return { ok: res.ok, status: res.status, data: json as T, error };
}

/** A picture the API keeps, passed on as it is (only to who may see it: the API checks). */
export async function apiFile(
  context: Ctx,
  path: string,
  /** `attachment`: saved under the name the API gives it. */
  how: 'inline' | 'attachment' = 'inline',
): Promise<Response> {
  const res = await fetch(new URL(`${apiUrl}/api/v1${path}`), {
    headers: { authorization: `Bearer ${getAuth(context).accessToken}` },
  });
  if (!res.ok) throw new Response(null, { status: res.status });
  return new Response(res.body, {
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/octet-stream',
      'content-disposition':
        (how === 'attachment' && res.headers.get('content-disposition')) || how,
      'x-content-type-options': 'nosniff',
    },
  });
}

/** For loaders: return the data, or turn an API failure into a routed error response. */
export async function apiOrThrow<T>(context: Ctx, path: string, init?: ApiInit): Promise<T> {
  const result = await api<T>(context, path, init);
  if (result.status === 401)
    throw redirect('/login', { headers: { 'Set-Cookie': await clearAuth() } });
  if (!result.ok) {
    throw new Response(result.error?.message ?? 'Request failed', {
      status: result.status,
      statusText: result.error?.code,
    });
  }
  return result.data;
}
