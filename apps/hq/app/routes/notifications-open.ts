import {
  notificationReadInputSchema,
  type Location,
  type Notification,
  type PageViewer,
} from '@tably/domain';
import { redirect } from 'react-router';
import { api, apiOrThrow } from '../lib/api.server';
import { openingOf } from '../lib/notifications';
import { locationCookie, readLocationId } from '../lib/session.server';
import type { Route } from './+types/notifications-open';

export const loader = () => redirect('/notifications');

/** A click on a notification: read, and on to its page, which the server works out from the notification itself. */
export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const asked = notificationReadInputSchema.safeParse({
    items: [{ kind: form.get('kind'), id: form.get('id') }],
  });
  if (!asked.success) return redirect('/notifications');
  const [read, me, places, saved] = await Promise.all([
    api<{ rows: Notification[] }>(context, '/me/notifications/read', {
      method: 'POST',
      body: asked.data,
    }),
    apiOrThrow<{ membership: PageViewer }>(context, '/me'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    readLocationId(request),
  ]);
  const found = read.ok ? read.data.rows[0] : undefined;
  // Not theirs to see any more: the list says what is.
  if (!found) return redirect('/notifications');
  const { to, locationId } = openingOf(found, me.membership, places.locations, saved);
  return redirect(
    to,
    locationId
      ? { headers: { 'Set-Cookie': await locationCookie.serialize(locationId) } }
      : undefined,
  );
}
