import {
  NOTIFICATIONS_LATEST,
  notificationText,
  type Notification,
  type NotificationKind,
  type NotificationList,
} from '@tably/domain';
import {
  Badge,
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  UnreadDot,
} from '@tably/ui';
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  CircleCheck,
  CreditCard,
  FileX2,
  Printer,
  Receipt,
  RefreshCwOff,
  ShieldAlert,
  TabletSmartphone,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Form, Link, useLocation } from 'react-router';
import { notificationLine, unreadLabel } from '../lib/notifications';

const ICON: Record<NotificationKind, LucideIcon> = {
  online_order: Receipt,
  low_stock: TriangleAlert,
  device_offline: TabletSmartphone,
  device_online: CircleCheck,
  printer_problem: Printer,
  sync_problem: RefreshCwOff,
  write_off: FileX2,
  credit_transfer: ArrowRightLeft,
  pin_refused: ShieldAlert,
  refund: CreditCard,
};
/** One colour per meaning, as everywhere: something is wrong, something is short, somebody has to say yes. */
const TONE: Record<NotificationKind, string> = {
  online_order: 'bg-info-soft text-info',
  low_stock: 'bg-warning-soft text-warning',
  device_offline: 'bg-danger-soft text-danger',
  device_online: 'bg-success-soft text-success',
  printer_problem: 'bg-warning-soft text-warning',
  sync_problem: 'bg-danger-soft text-danger',
  write_off: 'bg-primary-soft text-primary',
  credit_transfer: 'bg-primary-soft text-primary',
  pin_refused: 'bg-danger-soft text-danger',
  refund: 'bg-success-soft text-success',
};

/**
 * One notification: a button that marks it read and opens its page (`routes/notifications-open.ts`), so it works before the
 * page is live as well.
 */
export function NotificationRow({
  row,
  now,
  places,
  size,
  children,
}: {
  row: Notification;
  now: number;
  /** How many locations the reader has: with one, its name says nothing. */
  places: number;
  size: 'panel' | 'page';
  children?: React.ReactNode;
}) {
  const Icon = ICON[row.kind];
  const page = size === 'page';
  return (
    <Form method="post" action="/notifications/open">
      <input type="hidden" name="kind" value={row.kind} />
      <input type="hidden" name="id" value={row.id} />
      <button
        type="submit"
        className={cn(
          'flex w-full items-center gap-1.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
          page ? 'gap-2 px-3 py-1.5 max-sm:px-2' : 'px-2 py-1.5',
          page && row.unread && 'bg-background',
        )}
      >
        <span
          aria-hidden
          className={cn(
            'flex shrink-0 items-center justify-center',
            page ? 'size-5.5 rounded-md' : 'size-4.5 rounded-full',
            row.unread ? TONE[row.kind] : 'bg-muted text-muted-foreground',
          )}
        >
          <Icon className={page ? 'size-2.5' : 'size-2.25'} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 text-body font-medium">
            <span className="truncate">
              {notificationText(row).title}
              {row.unread ? <span className="sr-only">, new</span> : null}
            </span>
            {row.unread ? (
              <span aria-hidden className="size-1 shrink-0 rounded-full bg-primary" />
            ) : null}
          </span>
          <span
            className={cn(
              'block text-body text-muted-foreground',
              page ? 'mt-0.5 break-words' : 'line-clamp-2',
            )}
          >
            {notificationLine(row, now, places)}
          </span>
        </span>
        {children}
      </button>
    </Form>
  );
}

type Latest = { list: NotificationList | null; failed: boolean };

async function askLatest(signal: AbortSignal): Promise<Latest> {
  const res = await fetch('/notifications/latest', { signal });
  // Sent to the sign-in page: the session ended. The page itself goes there and comes back.
  if (res.redirected) window.location.reload();
  if (!res.ok) return { list: null, failed: true };
  return { list: (await res.json()) as NotificationList, failed: false };
}

/** What the bell opens: the newest few, asked for each time and again when something new came in. */
function LatestNotifications({ unread, places }: { unread: number; places: number }) {
  const [latest, setLatest] = useState<Latest | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    askLatest(stop.signal)
      .catch(() => ({ list: null, failed: true }))
      .then((answer) => {
        // What was there stays when a later look fails.
        if (!stop.signal.aborted) setLatest((was) => (answer.failed && was?.list ? was : answer));
      });
    return () => stop.abort();
  }, [attempt, unread]);
  const list = latest?.list;
  const fresh = list?.unread ?? unread;
  return (
    <>
      <div className="flex h-7 items-center justify-between gap-1 border-b px-2">
        <h2 className="text-title-sm font-semibold">Notifications</h2>
        {fresh > 0 ? (
          <Badge tone="primary" className="rounded-full">
            {unreadLabel(fresh)} new
          </Badge>
        ) : null}
      </div>
      {list ? (
        list.rows.length === 0 ? (
          <p role="status" className="px-2 py-5 text-center text-body text-muted-foreground">
            Nothing has happened yet. New orders, low stock and device problems show here.
          </p>
        ) : (
          <ul aria-label="Latest notifications">
            {list.rows.map((row) => (
              <li key={`${row.kind} ${row.id}`}>
                <NotificationRow
                  row={row}
                  now={Date.parse(list.now)}
                  places={places}
                  size="panel"
                />
              </li>
            ))}
          </ul>
        )
      ) : latest?.failed ? (
        <div role="alert" className="grid justify-items-center gap-1.5 px-2 py-4 text-center">
          <p className="text-body text-muted-foreground">Your notifications did not load.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLatest(null);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <div role="status">
          <span className="sr-only">Loading your notifications</span>
          {Array.from({ length: NOTIFICATIONS_LATEST }, (_, i) => (
            <div
              key={i}
              aria-hidden
              className="flex animate-pulse items-center gap-1.5 px-2 py-1.5"
            >
              <span className="size-4.5 shrink-0 rounded-full bg-muted" />
              <span className="grid flex-1 gap-1">
                <span className="h-1.5 w-1/2 rounded-sm bg-muted" />
                <span className="h-1.5 w-4/5 rounded-sm bg-muted" />
              </span>
            </div>
          ))}
        </div>
      )}
      <Link
        to="/notifications"
        className="flex h-6.5 items-center justify-center gap-2 border-t text-body font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        View all notifications <ArrowRight className="size-2" aria-hidden />
      </Link>
    </>
  );
}

/** The bell of the top bar, with a red dot while something is new. */
export function NotificationBell({ unread, places }: { unread: number; places: number }) {
  // Open until the next page: a notification and "View all" both lead to one.
  const { key: visit, pathname } = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const label = unread > 0 ? `Notifications, ${unreadLabel(unread)} new` : 'Notifications';
  return (
    <Popover open={openAt === visit} onOpenChange={(open) => setOpenAt(open ? visit : null)}>
      <Tooltip label={label}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            aria-label={label}
            className={cn(
              'relative aria-expanded:border-primary aria-expanded:bg-primary-soft aria-expanded:text-primary',
              pathname === '/notifications' && 'border-primary bg-primary-soft text-primary',
            )}
          >
            <Bell aria-hidden />
            {unread > 0 ? <UnreadDot tone="danger" /> : null}
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent aria-label="Notifications" className="w-48">
        <LatestNotifications unread={unread} places={places} />
      </PopoverContent>
    </Popover>
  );
}
