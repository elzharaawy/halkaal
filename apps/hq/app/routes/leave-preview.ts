import type { LeavePreview } from '@tably/domain';
import { api } from '../lib/api.server';
import { timesheetVenue } from '../lib/timesheets.server';
import type { Route } from './+types/leave-preview';

/** The Request leave dialog's hint: rota shifts on the chosen days, their hours and the balance left. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const venue = await timesheetVenue(request, context);
  const url = new URL(request.url);
  const query = Object.fromEntries(
    ['membershipId', 'policyId', 'startsOn', 'endsOn'].map((k) => [
      k,
      url.searchParams.get(k) || null,
    ]),
  );
  const res = await api<LeavePreview>(context, `/locations/${venue.id}/leave-preview`, { query });
  return res.ok ? { preview: res.data } : { preview: null };
}
