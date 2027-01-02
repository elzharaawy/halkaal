import { z } from 'zod';
import {
  onlinePauseSchema,
  publicOnlineOrderSchema,
  rejectOnlineOrderSchema,
  relayOnlineActorSchema,
  relayOnlineLineSchema,
} from './online-orders';
import { reportHeader } from './operations-reports';
import { uuidSchema } from './schemas';
import { cartLineSchema, quoteSchema } from './storefront-quote';

/**
 * Orders from the table by QR (docs/phase-8-plan.md §10). A guest scans the code on their table and sends a request; a waiter
 * accepts it, and only then its items go on the table's bill and to the kitchen. No name or phone is asked, and no answer to
 * a guest names the bill, another table or another venue.
 */

/** 128 random bits, base64url: the last part of a table's address, `/<storefront>/t/<code>`. */
export const TABLE_CODE_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const codeSchema = z.string().regex(TABLE_CODE_PATTERN, 'That is not a table code');

export const TABLE_REQUEST_STATUSES = ['pending', 'accepted', 'rejected', 'expired'] as const;
export type TableRequestStatus = (typeof TABLE_REQUEST_STATUSES)[number];

/** A waiter has this long to answer; then the guest is told to call one. */
export const TABLE_REQUEST_ANSWER_MINUTES = 10;
export const MAX_TABLE_LINES = 30;
export const MAX_TABLE_LINE_QUANTITY = 20;
/** Requests one table may send in an hour, whatever became of them. */
export const MAX_TABLE_REQUESTS_PER_HOUR = 12;
/** Requests from one address in 10 minutes: the guests of a venue share its Wi-Fi, so this is high. */
export const MAX_TABLE_REQUESTS_PER_ADDRESS = 60;
/** A phone's own requests are shown to it this long. */
export const TABLE_REQUEST_SHOWN_HOURS = 12;
/** The first Relay that can put a table's order on a bill. */
export const TABLE_ORDERS_RELAY_VERSION = '0.1.9';

/** Why a table's code takes no order now. The menu shows either way. */
export const TABLE_CLOSED_REASONS = ['off', 'unavailable', 'offline', 'paused', 'closed'] as const;
export type TableClosedReason = (typeof TABLE_CLOSED_REASONS)[number];

// ─── the guest (public) ──────────────────────────────────────────────────────

export const tableCodeRequestSchema = z.strictObject({ code: codeSchema });
export const publicTableSchema = z.strictObject({
  table: z.string(),
  open: z.boolean(),
  closedReason: z.enum(TABLE_CLOSED_REASONS).nullable(),
});
export type PublicTable = z.infer<typeof publicTableSchema>;

const tableLines = z
  .array(cartLineSchema.extend({ quantity: z.number().int().min(1).max(MAX_TABLE_LINE_QUANTITY) }))
  .min(1)
  .max(MAX_TABLE_LINES);

export const tableQuoteRequestSchema = z.strictObject({ code: codeSchema, lines: tableLines });
export const tableQuoteSchema = quoteSchema.omit({
  slots: true,
  pickupAt: true,
  pickupMoved: true,
});
export type TableQuote = z.infer<typeof tableQuoteSchema>;

export const tableRequestInputSchema = z.strictObject({
  code: codeSchema,
  /** Made by the browser once per request: a retry or a double tap gives back the same one. */
  idempotencyKey: uuidSchema,
  lines: tableLines,
  humanToken: z.string().min(1).max(2048).optional(),
});
export type TableRequestInput = z.infer<typeof tableRequestInputSchema>;

export const publicTableRequestSchema = z.strictObject({
  status: z.enum(TABLE_REQUEST_STATUSES),
  table: z.string(),
  sentAt: z.string(),
  expiresAt: z.string(),
  /** What the waiter wrote when it was not accepted. */
  rejectReason: z.string().nullable(),
  lines: publicOnlineOrderSchema.shape.lines,
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
});
export type PublicTableRequest = z.infer<typeof publicTableRequestSchema>;
export const PUBLIC_TABLE_REQUEST_KEYS = Object.keys(publicTableRequestSchema.shape);

export const tableRequestResultSchema = z.strictObject({
  /** This phone's key to its request: only the hash is stored. */
  token: z.string(),
  request: publicTableRequestSchema,
});
export type TableRequestResult = z.infer<typeof tableRequestResultSchema>;

export const tableStatusRequestSchema = z.strictObject({
  tokens: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{43}$/))
    .min(1)
    .max(20),
});
export const tableStatusSchema = z.strictObject({
  /** In the order the tokens were sent; null: unknown, or older than `TABLE_REQUEST_SHOWN_HOURS`. */
  requests: z.array(publicTableRequestSchema.nullable()),
});
export type TableStatus = z.infer<typeof tableStatusSchema>;

// ─── the waiter ──────────────────────────────────────────────────────────────

export const tableRequestSchema = z.object({
  id: uuidSchema,
  tableId: uuidSchema,
  tableName: z.string(),
  status: z.enum(TABLE_REQUEST_STATUSES),
  createdAt: z.string(),
  expiresAt: z.string(),
  decidedAt: z.string().nullable(),
  decidedByName: z.string().nullable(),
  rejectReason: z.string().nullable(),
  lines: z.array(
    publicOnlineOrderSchema.shape.lines.element.extend({
      netMinor: z.number().int(),
      /** The waiter must check the guest's age. */
      alcohol: z.boolean(),
    }),
  ),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  /** Waiting: the table's open bill, which the items would go on (null: accepting opens one). */
  bill: z.object({ number: z.number().int(), totalMinor: z.number().int() }).nullable(),
  /** Accepted: the bill the items are on. Null while a Relay's change has not arrived. */
  orderId: uuidSchema.nullable(),
  orderNumber: z.number().int().nullable(),
});
export type TableRequest = z.infer<typeof tableRequestSchema>;

export const tableRequestsListSchema = z.object({
  requests: z.array(tableRequestSchema),
  /** The venue takes table orders (HQ's switch, on a published storefront). */
  on: z.boolean(),
  pausedUntil: z.string().nullable(),
});
export type TableRequestsList = z.infer<typeof tableRequestsListSchema>;

export const acceptTableRequestSchema = z.object({
  /** Guests at the table, for a bill this opens. */
  covers: z.number().int().min(1).max(100).default(1),
});
export const rejectTableRequestSchema = rejectOnlineOrderSchema;
export const tablePauseSchema = onlinePauseSchema;

// ─── Relay locations ─────────────────────────────────────────────────────────

export const relayTableAcceptSchema = z.object({
  /** The Relay's own id for this answer: the same id again is the same answer. */
  claimId: uuidSchema,
  by: relayOnlineActorSchema,
});
export const relayTableRejectSchema = rejectTableRequestSchema.extend({
  by: relayOnlineActorSchema,
});
export const relayTableAcceptedSchema = z.object({
  request: tableRequestSchema,
  lines: z.array(relayOnlineLineSchema.extend({ alcohol: z.boolean() })),
});
export type RelayTableAccepted = z.infer<typeof relayTableAcceptedSchema>;

// ─── HQ ──────────────────────────────────────────────────────────────────────

export const storefrontSwitchesSchema = z
  .strictObject({ pickupOrders: z.boolean().optional(), tableOrders: z.boolean().optional() })
  .refine((s) => s.pickupOrders !== undefined || s.tableOrders !== undefined, 'Nothing to change');

export const tableCodesSchema = z.object({
  /** Table orders are on: the codes take orders. Off: `codes` is empty and a table's QR code opens the menu. */
  on: z.boolean(),
  codes: z.array(
    z.object({
      tableId: uuidSchema,
      code: z.string(),
      madeAt: z.string(),
      madeByName: z.string(),
      /** It replaced an older one. */
      renewed: z.boolean(),
    }),
  ),
});
export type TableCodes = z.infer<typeof tableCodesSchema>;
export const renewTableCodesSchema = z.object({
  /** One table; left out: every table. */
  tableId: uuidSchema.optional(),
});

export const tableOrdersReportSchema = z.object({
  ...reportHeader,
  requests: z.number().int(),
  accepted: z.number().int(),
  rejected: z.number().int(),
  expired: z.number().int(),
  waiting: z.number().int(),
  /** Accepted, with tax: what went on bills. A bill may change after. */
  acceptedMinor: z.number().int(),
  averageAcceptSeconds: z.number().int().nullable(),
  byWaiter: z.array(
    z.object({
      name: z.string(),
      accepted: z.number().int(),
      rejected: z.number().int(),
      averageAcceptSeconds: z.number().int().nullable(),
    }),
  ),
  rows: z.array(
    z.object({
      id: uuidSchema,
      at: z.string(),
      timezone: z.string(),
      locationName: z.string(),
      tableName: z.string(),
      /** "1 × Bruschetta, 1 × Peroni draft". */
      items: z.string(),
      totalMinor: z.number().int(),
      status: z.enum(TABLE_REQUEST_STATUSES),
      rejectReason: z.string().nullable(),
      byName: z.string().nullable(),
      /** From sent to answered. */
      seconds: z.number().int().nullable(),
      orderId: uuidSchema.nullable(),
      orderNumber: z.number().int().nullable(),
      /** Accepted at a Relay, and its bill has not reached the cloud. */
      billMissing: z.boolean(),
    }),
  ),
});
export type TableOrdersReport = z.infer<typeof tableOrdersReportSchema>;

const average = (seconds: readonly number[]) =>
  seconds.length ? Math.round(seconds.reduce((s, n) => s + n, 0) / seconds.length) : null;

/** The report's figures from its rows. */
export function tableOrdersSummary(
  rows: TableOrdersReport['rows'],
): Omit<TableOrdersReport, keyof typeof reportHeader | 'rows'> {
  const of = (status: TableRequestStatus) => rows.filter((r) => r.status === status);
  const times = (list: TableOrdersReport['rows']) =>
    average(list.filter((r) => r.status === 'accepted').map((r) => r.seconds ?? 0));
  const names = [...new Set(rows.flatMap((r) => (r.byName ? [r.byName] : [])))];
  return {
    requests: rows.length,
    accepted: of('accepted').length,
    rejected: of('rejected').length,
    expired: of('expired').length,
    waiting: of('pending').length,
    acceptedMinor: of('accepted').reduce((s, r) => s + r.totalMinor, 0),
    averageAcceptSeconds: times(rows),
    byWaiter: names
      .map((name) => {
        const mine = rows.filter((r) => r.byName === name);
        return {
          name,
          accepted: mine.filter((r) => r.status === 'accepted').length,
          rejected: mine.filter((r) => r.status === 'rejected').length,
          averageAcceptSeconds: times(mine),
        };
      })
      .sort((a, b) => b.accepted - a.accepted || a.name.localeCompare(b.name)),
  };
}

export const TABLE_REQUEST_LABEL: Record<TableRequestStatus, string> = {
  pending: 'Waiting',
  accepted: 'Accepted',
  rejected: 'Rejected',
  expired: 'No answer',
};

/** "58 s", "1 min 12 s". */
export function answerTime(seconds: number | null): string {
  if (seconds === null) return '–';
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
