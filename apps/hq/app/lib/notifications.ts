import {
  canOpenPage,
  hqPage,
  NOTIFICATION_COUNT_MAX,
  notificationAge,
  notificationText,
  type HqPageKey,
  type Location,
  type Notification,
  type PageViewer,
} from '@tably/domain';

/** What the bell and the list say of how many are new: it stops counting. */
export const unreadLabel = (n: number): string =>
  n >= NOTIFICATION_COUNT_MAX ? `${NOTIFICATION_COUNT_MAX - 1}+` : String(n);

/** The second line of a row: the facts, where (when somebody has several places), and when. */
export const notificationLine = (n: Notification, now: number, places: number): string =>
  [notificationText(n).summary, places > 1 && n.locationName, notificationAge(n, now)]
    .filter(Boolean)
    .join(' · ');

export const byDay = (rows: readonly Notification[]) =>
  [
    { label: 'Today', rows: rows.filter((r) => r.today) },
    { label: 'Earlier', rows: rows.filter((r) => !r.today) },
  ].filter((g) => g.rows.length > 0);

/** Everything on the page and before: a row may be a moment ahead of the API's clock (the database has its own). */
export const readUntil = (list: { now: string; rows: readonly { at: string }[] }): string =>
  list.rows.reduce((last, r) => (r.at > last ? r.at : last), list.now);

/** The page a notification is about, and whether it shows the location (or the business) HQ is set to. */
function pageOf(n: Notification): {
  page: HqPageKey;
  to: string;
  follows: 'location' | 'business' | null;
} {
  const at = (page: HqPageKey, follows: 'location' | 'business' | null = null, to?: string) => ({
    page,
    to: to ?? hqPage(page).path,
    follows,
  });
  switch (n.kind) {
    case 'online_order':
      return at('online-orders', 'location');
    case 'low_stock':
      return at('stock-items', 'location', `/inventory/${n.subjectId}`);
    case 'device_offline':
    case 'device_online':
      return at('devices');
    case 'printer_problem':
      return at('printers');
    case 'sync_problem':
      return at('relay-sync');
    case 'write_off':
      return at('report-write-offs', 'business');
    case 'credit_transfer':
      return at('report-credit-transfers', 'business');
    case 'pin_refused':
      return at(
        'order-audit',
        'location',
        n.orderId ? `/orders/audit?order=${n.orderId}` : undefined,
      );
    case 'refund':
      return at('orders', 'location', `/orders?order=${n.orderId}`);
  }
}

/**
 * Where a notification leads, and the location HQ has to be set to for that page to show it: null when it shows it as HQ is
 * now. Somebody who may not open that page gets their list.
 */
export function openingOf(
  n: Notification,
  viewer: PageViewer,
  locations: readonly Pick<Location, 'id' | 'businessId' | 'kind'>[],
  saved: string | null,
): { to: string; locationId: string | null } {
  const { page, to, follows } = pageOf(n);
  if (!canOpenPage(hqPage(page), viewer)) return { to: '/notifications', locationId: null };
  if (!follows) return { to, locationId: null };
  // As the pages do it: the selected location, else the first.
  const venues = locations.filter((l) => l.kind === 'venue');
  const current = locations.find((l) => l.id === saved) ?? venues[0];
  const shows =
    follows === 'location' ? current?.id === n.locationId : current?.businessId === n.businessId;
  if (shows) return { to, locationId: null };
  return {
    to,
    locationId: n.locationId ?? venues.find((l) => l.businessId === n.businessId)?.id ?? null,
  };
}
