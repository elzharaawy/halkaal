import type { NavCounts } from '@tably/domain';
import { api } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { Route } from './+types/nav-counts';

/** The sidebar's live counts for the selected location (or all), polled by `useNavCounts`. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const res = await api<NavCounts>(context, '/me/nav-counts', {
    query: { locationId: await readLocationId(request) },
  });
  return { counts: res.ok ? res.data : null };
}
