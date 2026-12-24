import { apiFile } from '../lib/api.server';
import type { Route } from './+types/photo';

/** A menu photo or the receipt logo. A changed one has a new address, so the browser may keep it (`requireSignIn`). */
export function loader({ request, params, context }: Route.LoaderArgs) {
  if (!/^[0-9a-f-]{36}$/.test(params.id)) throw new Response(null, { status: 404 });
  const size = new URL(request.url).searchParams.get('size') === 'full' ? 'full' : 'thumb';
  return apiFile(context, `/photos/${params.id}?size=${size}`);
}
