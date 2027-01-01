import { canOpenPage, HQ_PAGES, type PageViewer } from '@tably/domain';
import { matchPath, type MiddlewareFunction } from 'react-router';
import { api, getAuth, type Ctx } from './api.server';

/**
 * Who is asking, from the access token's claims. HQ got the token from the API and keeps it in its own encrypted cookie,
 * so its payload can be read without checking the signature again; the API checks it on every call anyway.
 */
export function viewerOf(accessToken: string): PageViewer {
  const claims = JSON.parse(
    Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as { perms: string[]; lid: string | null };
  return { permissions: claims.perms, locationId: claims.lid };
}

/** The address as the router matches it: each part decoded. */
function decoded(pathname: string): string {
  try {
    return pathname
      .split('/')
      .map((part) => decodeURIComponent(part))
      .join('/');
  } catch {
    return pathname;
  }
}

/** True when the address is a sidebar page this person may not open. */
export function isRefused(pathname: string, who: PageViewer): boolean {
  const path = decoded(pathname);
  return HQ_PAGES.some((p) => matchPath(p.path, path) !== null && !canOpenPage(p, who));
}

const isSidebarPage = (pathname: string) => {
  const path = decoded(pathname);
  return HQ_PAGES.some((p) => matchPath(p.path, path) !== null);
};

/** Their access now: a role may have changed since the token was made. The token's claims when the API does not say. */
export async function viewerNow(context: Ctx): Promise<PageViewer> {
  const me = await api<{ membership: PageViewer }>(context, '/me');
  return me.ok ? me.data.membership : viewerOf(getAuth(context).accessToken);
}

/**
 * Route middleware after `requireSignIn`: a page the sidebar hides from someone is refused when they type its address
 * (loading it and posting to it). The API refuses its data too; this also covers pages whose data is open to everyone.
 */
export const requirePageAccess: MiddlewareFunction<Response> = async (
  { request, context },
  next,
) => {
  const { pathname } = new URL(request.url);
  if (isSidebarPage(pathname) && isRefused(pathname, await viewerNow(context)))
    throw new Response('Your role does not include this page.', {
      status: 403,
      statusText: 'MISSING_PERMISSION',
    });
  return next();
};
