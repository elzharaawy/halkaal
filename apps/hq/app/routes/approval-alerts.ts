import { api } from '../lib/api.server';
import type { Route } from './+types/approval-alerts';

/** "Mark as seen" on a refused offline PIN (`ApprovalAlerts`, on every page). */
export async function action({ request, context }: Route.ActionArgs) {
  const id = String((await request.formData()).get('id'));
  const res = await api(context, `/approval-alerts/${encodeURIComponent(id)}/seen`, {
    method: 'POST',
  });
  return res.ok
    ? { ok: true as const }
    : { ok: false as const, error: res.error?.message ?? 'Try again' };
}
