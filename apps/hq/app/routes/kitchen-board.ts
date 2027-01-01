import type { HqKitchenBoard } from '@tably/domain';
import { api } from '../lib/api.server';
import { ID } from '../lib/hq-kitchen.server';
import type { Route } from './+types/kitchen-board';

/** The board of the location an open kitchen page shows, read again every few seconds (`useKitchenBoard`). */
export async function loader({ request, context }: Route.LoaderArgs) {
  const id = new URL(request.url).searchParams.get('location') ?? '';
  if (!ID.test(id)) return new Response(null, { status: 400 });
  const res = await api<HqKitchenBoard>(context, `/locations/${id}/kitchen-board`);
  return res.ok ? Response.json(res.data) : new Response(null, { status: res.status });
}
