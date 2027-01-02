import { NOTIFICATIONS_LATEST, type NotificationList } from '@tably/domain';
import { api } from '../lib/api.server';
import type { Route } from './+types/notifications-latest';

/** The newest few, for the bell's panel, asked for when it opens. */
export async function loader({ context }: Route.LoaderArgs) {
  const res = await api<NotificationList>(context, '/me/notifications', {
    query: { limit: String(NOTIFICATIONS_LATEST) },
  });
  return res.ok ? Response.json(res.data) : Response.json(null, { status: 502 });
}
