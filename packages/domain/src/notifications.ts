import { z } from 'zod';
import type { Permission } from './enums';
import { formatMinor } from './money';
import { relayEventLabel } from './order-audit';
import { formatQuantity, type StockBaseUnit } from './quantity';
import { PRINTER_STATES, type PrinterState } from './relay-schemas';
import { uuidSchema } from './schemas';

/**
 * HQ's bell. A notification is read from the record of what happened (an online order, a refund, a request), so it can never
 * say something else than that record; only what no record keeps is written down as an event of its own. Stored besides: who
 * has read what. One that was dealt with (the order answered, the device back) is no longer new to anybody.
 */

/** What Tably notes itself, once each. */
export const NOTIFICATION_EVENT_KINDS = [
  'low_stock',
  'device_offline',
  'device_online',
  'printer_problem',
] as const;
export type NotificationEventKind = (typeof NOTIFICATION_EVENT_KINDS)[number];

export const NOTIFICATION_KINDS = [
  ...NOTIFICATION_EVENT_KINDS,
  'online_order',
  'sync_problem',
  'write_off',
  'credit_transfer',
  'pin_refused',
  'refund',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_TYPES = [
  'orders',
  'inventory',
  'devices',
  'approvals',
  'payments',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export const NOTIFICATION_TYPE_LABEL: Record<NotificationType, string> = {
  orders: 'Orders',
  inventory: 'Inventory',
  devices: 'Devices',
  approvals: 'Approvals',
  payments: 'Payments',
};

/** The filter each kind is under, and who hears of it: whoever may open the page it leads to. */
export const NOTIFICATION_KIND: Record<
  NotificationKind,
  { type: NotificationType; permission: Permission; allLocations?: true }
> = {
  online_order: { type: 'orders', permission: 'pos:use' },
  low_stock: { type: 'inventory', permission: 'inventory:view' },
  device_offline: { type: 'devices', permission: 'devices:manage' },
  device_online: { type: 'devices', permission: 'devices:manage' },
  printer_problem: { type: 'devices', permission: 'devices:manage' },
  sync_problem: { type: 'devices', permission: 'devices:manage' },
  // Only who may answer the request, and that needs every location of the business.
  write_off: { type: 'approvals', permission: 'customers:write_off', allLocations: true },
  credit_transfer: { type: 'approvals', permission: 'credit:transfer', allLocations: true },
  pin_refused: { type: 'approvals', permission: 'orders:void' },
  refund: { type: 'payments', permission: 'reports:read' },
};

/** Any one of these gives somebody the bell and its page. */
export const NOTIFICATION_PERMISSIONS: readonly Permission[] = [
  ...new Set(NOTIFICATION_KINDS.map((k) => NOTIFICATION_KIND[k].permission)),
];

/** The kinds somebody hears of, wherever they may look. */
export const notificationKindsFor = (who: {
  permissions: readonly string[];
  locationId: string | null;
}): NotificationKind[] =>
  NOTIFICATION_KINDS.filter((k) => {
    const { permission, allLocations } = NOTIFICATION_KIND[k];
    return who.permissions.includes(permission) && !(allLocations && who.locationId !== null);
  });

/** An event nobody read is no longer new after this long; it stays in the list. */
export const NOTIFICATION_NEW_DAYS = 30;
/** The bell counts no further: "99+". */
export const NOTIFICATION_COUNT_MAX = 100;
/** Rows in the bell's panel, and on a page of the list. */
export const NOTIFICATIONS_LATEST = 4;
export const NOTIFICATIONS_PAGE = 25;
/** A device has to be silent this long before anybody is told: longer than the 2 minutes after which it shows as offline. */
export const NOTIFY_OFFLINE_AFTER_MS = 5 * 60_000;
/** A printer that comes and goes is told of once in this long. */
export const NOTIFY_PRINTER_EVERY_MS = 15 * 60_000;

export const notificationSchema = z.object({
  kind: z.enum(NOTIFICATION_KINDS),
  id: uuidSchema,
  at: z.iso.datetime(),
  /** Today on its location's clock, by the trading day. */
  today: z.boolean(),
  unread: z.boolean(),
  businessId: uuidSchema,
  /** Null: about the whole business. */
  locationId: uuidSchema.nullable(),
  locationName: z.string().nullable(),
  timezone: z.string(),
  /** The item, device or printer; the kind of a sync event; the table. Never a guest. */
  subject: z.string().nullable(),
  subjectId: uuidSchema.nullable(),
  amountMinor: z.number().int().nullable(),
  orderId: uuidSchema.nullable(),
  orderNumber: z.number().int().nullable(),
  /** The member of staff who asked for it or did it. */
  byName: z.string().nullable(),
  /** How it ended, once it did: "Accepted", "Approved by Ana Costa". Null while it waits, or when nothing can. */
  outcome: z.string().nullable(),
  data: z.record(z.string(), z.union([z.string(), z.number()])),
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationListSchema = z.object({
  rows: z.array(notificationSchema),
  /** New ones of every type, at most `NOTIFICATION_COUNT_MAX`. */
  unread: z.number().int(),
  /** Where the next, older page starts. */
  next: z.string().nullable(),
  /** The API's clock, for "2 min ago" and for "mark all as read". */
  now: z.iso.datetime(),
});
export type NotificationList = z.infer<typeof notificationListSchema>;

/** Where a page starts: right after this one, in the order of the list. */
const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)_([0-9a-f-]{36})$/;
export const notificationQuerySchema = z.object({
  view: z.enum(['all', 'unread']).default('all'),
  type: z.enum(NOTIFICATION_TYPES).optional(),
  before: z.string().regex(CURSOR).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(NOTIFICATIONS_PAGE),
});
export const notificationCursor = (cursor: string): { at: string; id: string } => {
  const [, at, id] = CURSOR.exec(cursor)!;
  return { at: at!, id: id! };
};

export const notificationReadInputSchema = z.object({
  items: z
    .array(z.object({ kind: z.enum(NOTIFICATION_KINDS), id: uuidSchema }))
    .min(1)
    .max(100),
});
/** Everything up to when the list was read: what came in since is still new. */
export const notificationReadAllInputSchema = z.object({ until: z.iso.datetime() });

const PRINTER_TROUBLE: Partial<Record<PrinterState, string>> = {
  offline: 'It does not answer',
  paper_out: 'Out of paper',
  paper_low: 'Paper is low',
};
const isPrinterState = (s: unknown): s is PrinterState =>
  (PRINTER_STATES as readonly unknown[]).includes(s);

/** "12 min", "3 h", "2 days". */
export function offlineSpan(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

/** A clock time at the location. */
const clock = (iso: string, timezone: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    minute: '2-digit',
  });

/** What a notification says: a title, and a line of facts from its record. */
export function notificationText(n: Notification): { title: string; summary: string } {
  const d = n.data;
  const money = n.amountMinor === null ? null : formatMinor(n.amountMinor);
  const facts = (...parts: (string | null | false | undefined)[]) =>
    parts.filter(Boolean).join(' · ');
  switch (n.kind) {
    case 'online_order':
      return {
        title: 'New online order',
        summary: facts(
          money,
          `${d.items} ${d.items === 1 ? 'item' : 'items'}`,
          `pickup ${clock(String(d.pickupAt), n.timezone)}`,
          n.outcome,
        ),
      };
    case 'low_stock':
      return {
        title: 'Low stock',
        summary: `${n.subject} · ${formatQuantity(Number(d.qtyMilli), d.unit as StockBaseUnit)} left, par ${formatQuantity(Number(d.parMilli), d.unit as StockBaseUnit)}`,
      };
    case 'device_offline':
      return {
        title: d.device === 'relay' ? 'Relay offline' : 'Device offline',
        summary: facts(
          n.subject,
          `last seen ${clock(String(d.lastSeenAt), n.timezone)}`,
          n.outcome,
        ),
      };
    case 'device_online':
      return {
        title: d.device === 'relay' ? 'Relay back online' : 'Device back online',
        summary: facts(n.subject, `was offline for ${offlineSpan(Number(d.offlineMs))}`),
      };
    case 'printer_problem':
      return {
        title: 'Printer needs attention',
        summary: facts(
          n.subject,
          isPrinterState(d.state) && PRINTER_TROUBLE[d.state],
          Number(d.failed) > 0 && `${d.failed} not printed`,
        ),
      };
    case 'sync_problem':
      return {
        title: 'Sync problem',
        summary: facts(
          `${relayEventLabel(n.subject ?? '')} from the Relay was not saved`,
          n.outcome,
        ),
      };
    case 'write_off':
      return {
        title: 'Write-off to approve',
        summary: facts(money, `asked by ${n.byName}`, n.outcome),
      };
    case 'credit_transfer':
      return {
        title: 'Debt transfer to approve',
        summary: facts(money, `asked by ${n.byName}`, n.outcome),
      };
    case 'pin_refused':
      return {
        title: 'Manager PIN refused',
        summary: facts(
          money,
          n.subject ? `table ${n.subject}` : n.orderNumber !== null && `order #${n.orderNumber}`,
          `by ${n.byName}`,
          n.outcome,
        ),
      };
    case 'refund':
      return {
        title: 'Refund',
        summary: facts(`${money} back on order #${n.orderNumber}`, `by ${n.byName}`),
      };
  }
}

/** "just now", "2 min ago" for the last hour; else the time, and the day when it was not today. */
export function notificationAge(n: Notification, now: number): string {
  const ms = now - Date.parse(n.at);
  if (ms < 60_000) return 'just now';
  if (ms < 60 * 60_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (n.today) return clock(n.at, n.timezone);
  return new Date(n.at).toLocaleString('en-US', {
    timeZone: n.timezone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
