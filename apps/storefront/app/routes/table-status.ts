import type { TableStatus } from '@tably/domain';
import { publicApi } from '../lib/api.server';
import { guestAddress } from '../lib/guest.server';
import type { Route } from './+types/table-status';

/** What became of the orders a phone sent from its table (`useSent`), by the tokens it kept. Never cached. */
export async function action({ params, request }: Route.ActionArgs) {
  const body = (await request.json().catch(() => null)) as { tokens?: unknown } | null;
  const res = await publicApi<TableStatus>(
    `/storefronts/${encodeURIComponent(params.slug)}/table/status`,
    {
      method: 'POST',
      body: JSON.stringify({ tokens: body?.tokens }),
      headers: guestAddress(request),
    },
  );
  return Response.json(res.data, {
    status: res.data ? 200 : res.status,
    headers: { 'Cache-Control': 'no-store' },
  });
}
