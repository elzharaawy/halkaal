import type { ItemAvailability } from '@tably/domain';
import { api } from '../lib/api.server';
import { locationOf } from '../lib/hq-kitchen.server';
import type { Route } from './+types/kitchen-items';

/** What "86 an item" lists: everything this location sells, and what is sold out there. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const id = locationOf(request);
  if (!id) return new Response(null, { status: 400 });
  const res = await api<ItemAvailability>(context, `/locations/${id}/item-availability`);
  return res.ok
    ? Response.json(res.data.items)
    : Response.json({ error: res.error?.message }, { status: res.status });
}
