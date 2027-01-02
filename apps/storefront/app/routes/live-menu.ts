import { sharedStorefront } from '../lib/api.server';
import { todayLabel } from '../lib/hours';
import type { Route } from './+types/live-menu';

/** The menu and hours again, for a page that is already open (`useLiveMenu`). The same for every guest. */
export async function loader({ params }: Route.LoaderArgs) {
  const headers = { 'Cache-Control': 'no-store' };
  const found = await sharedStorefront(params.slug);
  if (!found) return Response.json(null, { status: 404, headers });
  return Response.json({ ...found, today: todayLabel(found.store) }, { headers });
}
