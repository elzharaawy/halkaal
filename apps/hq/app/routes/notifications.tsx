import {
  NOTIFICATION_KIND,
  NOTIFICATION_TYPE_LABEL,
  NOTIFICATION_TYPES,
  notificationKindsFor,
  type NotificationList,
} from '@tably/domain';
import { Badge, Button, Card, cn } from '@tably/ui';
import { BellOff } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useFetcher, useRevalidator, useRouteLoaderData } from 'react-router';
import { fail, FormError, useViewer, type ActionResult } from '../components/bits';
import { usePolledCounts } from '../components/app-nav';
import { NotificationRow } from '../components/notifications';
import { QuerySelect, useQueryLink } from '../components/sales-report-bar';
import { api, apiOrThrow } from '../lib/api.server';
import { byDay, readUntil, unreadLabel } from '../lib/notifications';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/notifications';

export const meta: Route.MetaFunction = () => [{ title: 'Notifications · Tably HQ' }];
export const handle: PageHandle = { section: 'Operations', title: 'Notifications' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const query = new URL(request.url).searchParams;
  const view = query.get('view') === 'unread' ? ('unread' as const) : ('all' as const);
  const type = NOTIFICATION_TYPES.find((t) => t === query.get('type')) ?? null;
  const before = query.get('before');
  const list = await apiOrThrow<NotificationList>(context, '/me/notifications', {
    query: { view, type, before },
  });
  return { list, view, type, older: before !== null };
}

/** "Mark all as read": everything up to when this page was loaded. */
export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const until = String((await request.formData()).get('until'));
  const res = await api(context, '/me/notifications/read-all', { method: 'POST', body: { until } });
  return res.ok ? { ok: true } : fail(res.error?.message ?? 'Something went wrong');
}

/** The list follows the bell: when the number of new ones is no longer the one shown here, it is read again. */
function useFresh(on: boolean, shown: number) {
  const count = usePolledCounts()?.notifications ?? null;
  const { revalidate } = useRevalidator();
  const seen = useRef(count);
  useEffect(() => {
    if (count === seen.current) return;
    seen.current = count;
    if (on && count !== shown) void revalidate();
  }, [count, shown, on, revalidate]);
}

const segment =
  'flex h-4.5 items-center rounded-md px-2 text-body text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[current=page]:bg-surface aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-sm';

export default function NotificationsPage({ loaderData }: Route.ComponentProps) {
  const { list, view, type, older } = loaderData;
  const link = useQueryLink();
  const viewer = useViewer();
  const places =
    useRouteLoaderData<{ locations: unknown[] }>('routes/app-layout')?.locations.length ?? 1;
  const readAll = useFetcher<ActionResult>();
  useFresh(!older, list.unread);
  const hears = new Set(notificationKindsFor(viewer).map((k) => NOTIFICATION_KIND[k].type));
  const types = NOTIFICATION_TYPES.filter((t) => hears.has(t));
  const now = Date.parse(list.now);
  const n = list.rows.length;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-display font-bold">Notifications</h2>
            {list.unread > 0 ? (
              <span className="inline-flex h-3 items-center rounded-full bg-primary px-1 text-caption font-medium text-on-primary">
                {unreadLabel(list.unread)} unread
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-body text-muted-foreground">
            {`What happened at ${places > 1 ? 'your locations' : 'your location'}: ${types
              .map((t) => NOTIFICATION_TYPE_LABEL[t].toLowerCase())
              .join(', ')}.`}
          </p>
        </div>
        {list.unread > 0 ? (
          <readAll.Form method="post">
            <input type="hidden" name="until" value={readUntil(list)} />
            <Button type="submit" variant="outline" disabled={readAll.state !== 'idle'}>
              Mark all as read
            </Button>
          </readAll.Form>
        ) : null}
      </div>
      <FormError message={readAll.data && !readAll.data.ok ? readAll.data.error : null} />
      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 max-sm:px-2">
          <nav aria-label="Which notifications" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
            {(
              [
                { value: 'all', label: 'All notifications' },
                { value: 'unread', label: `Unread (${unreadLabel(list.unread)})` },
              ] as const
            ).map((o) => (
              <Link
                key={o.value}
                to={link({ view: o.value === 'all' ? null : o.value, before: null })}
                aria-current={view === o.value ? 'page' : undefined}
                className={segment}
              >
                {o.label}
              </Link>
            ))}
          </nav>
          {types.length > 1 ? (
            <QuerySelect
              key={type}
              id="notification-type"
              name="type"
              label="Type"
              value={type ?? ''}
              options={[
                { value: '', label: 'All types' },
                ...types.map((t) => ({ value: t, label: NOTIFICATION_TYPE_LABEL[t] })),
              ]}
            />
          ) : null}
        </div>
        {byDay(list.rows).map((g) => (
          <section key={g.label} aria-label={g.label}>
            <h3 className="border-t bg-muted px-3 py-1 text-body font-medium max-sm:px-2">
              {g.label}
            </h3>
            <ul>
              {g.rows.map((row) => {
                const kind = NOTIFICATION_KIND[row.kind].type;
                return (
                  <li key={`${row.kind} ${row.id}`} className="border-t">
                    <NotificationRow row={row} now={now} places={places} size="page">
                      <Badge
                        tone={row.unread && kind === 'inventory' ? 'warning' : 'neutral'}
                        className={cn(
                          'shrink-0 rounded-full',
                          !(row.unread && kind === 'inventory') && 'text-foreground',
                        )}
                      >
                        {NOTIFICATION_TYPE_LABEL[kind]}
                      </Badge>
                    </NotificationRow>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {n === 0 ? (
          <div className="grid justify-items-center gap-1 border-t px-2 py-6 text-center">
            <BellOff className="size-3 text-muted-foreground" aria-hidden />
            <p className="font-medium">
              {view === 'unread' ? 'You have read everything' : 'Nothing here yet'}
            </p>
            <p className="text-body text-muted-foreground">
              {type
                ? `No notifications under ${NOTIFICATION_TYPE_LABEL[type]}.`
                : 'New ones show here by themselves.'}
            </p>
          </div>
        ) : null}
        <div
          className={cn(
            'flex min-h-5 flex-wrap items-center justify-between gap-1 border-t px-3 py-0.5 max-sm:px-2',
            n === 0 && !older && 'hidden',
          )}
        >
          <p role="status" className="text-caption text-muted-foreground">
            {!older && !list.next
              ? `Showing all ${n} ${n === 1 ? 'notification' : 'notifications'}`
              : `Showing ${n}${older ? ' older' : ''}`}
          </p>
          <div className="flex gap-1">
            {older ? (
              <Button asChild size="sm" variant="outline">
                <Link to={link({ before: null })}>Newest</Link>
              </Button>
            ) : null}
            {list.next ? (
              <Button asChild size="sm" variant="outline">
                <Link to={link({ before: list.next })}>Older</Link>
              </Button>
            ) : null}
          </div>
        </div>
      </Card>
    </div>
  );
}
