import type { HqApprovalAlert, NavCounts } from '@tably/domain';
import { api } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { Route } from './+types/nav-counts';

/** The sidebar's live counts for the selected location (or all) and the open alerts, polled by `useNavCounts`. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const [res, alerts] = await Promise.all([
    api<NavCounts>(context, '/me/nav-counts', {
      query: { locationId: await readLocationId(request) },
    }),
    api<{ alerts: HqApprovalAlert[] }>(context, '/me/approval-alerts'),
  ]);
  return { counts: res.ok ? res.data : null, alerts: alerts.ok ? alerts.data.alerts : null };
}
