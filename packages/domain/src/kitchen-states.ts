import { z } from 'zod';
import { maybeOrderType } from './order-types';
import { uuidSchema } from './schemas';

/*
 * Kitchen and waiter (docs/phase-10-plan.md, part 4): how far the kitchen is with an item, whether it was served, and what
 * the kitchen says when it cannot make it. Kept on the line beside its status, which money and stock go by.
 */

/** Relays before it know only whole tickets: new or done. */
export const KITCHEN_STATES_RELAY_VERSION = '0.1.11';

/** Ready food nobody served yet turns amber, then red, on the till. */
export const SERVE_WARN_MINUTES = 5;
export const SERVE_LATE_MINUTES = 10;
/** A finished ticket nobody bumped leaves the kitchen screen by itself after this long. */
export const BUMP_WAIT_HOURS = 24;

export const KITCHEN_STATES = ['sent', 'preparing', 'ready', 'served'] as const;
export type KitchenState = (typeof KITCHEN_STATES)[number];
export const KITCHEN_STATE_LABEL: Record<KitchenState, string> = {
  sent: 'Sent',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
};

/** The reason offered when the kitchen cannot make an item; it may type another. */
export const CANT_MAKE_REASON = 'Sold out';

/**
 * `open` waits for the waiter. `kept`: they said to make it after all. `voided`: it is off the bill. `refunded`: the bill
 * was paid, and its money given back. `withdrawn`: the kitchen can make it.
 */
export const KITCHEN_ASK_STATUSES = ['open', 'kept', 'voided', 'refunded', 'withdrawn'] as const;
export const kitchenAskSchema = z.object({
  /** Made by the kitchen screen. */
  id: uuidSchema,
  reason: z.string(),
  at: z.string(),
  /** The kitchen screen's name, as nobody signs in there, or who tapped it in HQ. */
  byName: z.string(),
  status: z.enum(KITCHEN_ASK_STATUSES),
  answeredAt: z.string().nullable(),
  answeredByName: z.string().nullable(),
});
export type KitchenAsk = z.infer<typeof kitchenAskSchema>;

export const lineKitchenSchema = z.object({
  preparingAt: z.string().nullable(),
  readyAt: z.string().nullable(),
  servedAt: z.string().nullable(),
  /** Null with a time: its ticket was bumped before items had a state, so it counts as served. */
  servedByName: z.string().nullable(),
  /** "Can't make this": the last request about this item. */
  ask: kitchenAskSchema.nullable(),
});
export type LineKitchen = z.infer<typeof lineKitchenSchema>;

/** How far a sent item is, and since when. */
export function kitchenStateOf(line: { sentAt?: string | null; kitchen?: LineKitchen | null }): {
  state: KitchenState;
  at: string | null;
} {
  const k = line.kitchen;
  if (k?.servedAt) return { state: 'served', at: k.servedAt };
  if (k?.readyAt) return { state: 'ready', at: k.readyAt };
  if (k?.preparingAt) return { state: 'preparing', at: k.preparingAt };
  return { state: 'sent', at: line.sentAt ?? null };
}

/** The kitchen's request that waits for an answer. */
export const openAskOf = (line: { kitchen?: LineKitchen | null }): KitchenAsk | null =>
  line.kitchen?.ask?.status === 'open' ? line.kitchen.ask : null;

// ─── the kitchen screen ─────────────────────────────────────────────────────

const KITCHEN_STEPS: readonly (readonly [KitchenState, KitchenState])[] = [
  ['sent', 'preparing'],
  ['preparing', 'ready'],
  ['ready', 'preparing'],
  ['ready', 'sent'],
  ['preparing', 'sent'],
];

/** A tap or its undo. `from` is what the screen showed: when that is no longer so, nothing changes. */
export const kitchenStepSchema = z
  .object({ from: z.enum(KITCHEN_STATES), to: z.enum(KITCHEN_STATES) })
  .refine(
    ({ from, to }) => KITCHEN_STEPS.some(([a, b]) => a === from && b === to),
    'The kitchen cannot do that step',
  );
export type KitchenStep = z.infer<typeof kitchenStepSchema>;

/** What a tap on an item does next; null when there is nothing left to do. */
export const nextStep = (state: KitchenState): KitchenStep | null =>
  state === 'sent'
    ? { from: 'sent', to: 'preparing' }
    : state === 'preparing'
      ? { from: 'preparing', to: 'ready' }
      : null;
/** The way back from a wrong tap. */
export const undoStep = (line: { kitchen?: LineKitchen | null }): KitchenStep | null => {
  const { state } = kitchenStateOf(line);
  if (state === 'preparing') return { from: 'preparing', to: 'sent' };
  if (state === 'ready')
    return { from: 'ready', to: line.kitchen?.preparingAt ? 'preparing' : 'sent' };
  return null;
};

const TICKET_STEPS: readonly (readonly [KitchenState, KitchenState])[] = [
  ['sent', 'preparing'],
  ['preparing', 'ready'],
  ['sent', 'ready'],
];

/** One item's step when a button moves a whole ticket. `from` is what was shown: when that is no longer so, the item stays as it is. */
export const ticketStepSchema = z
  .object({ lineId: uuidSchema, from: z.enum(KITCHEN_STATES), to: z.enum(KITCHEN_STATES) })
  .refine(
    ({ from, to }) => TICKET_STEPS.some(([a, b]) => a === from && b === to),
    'The kitchen cannot do that step',
  );
export type TicketStep = z.infer<typeof ticketStepSchema>;
/** "Start cooking" and "Finish cooking", on the kitchen screen and in HQ. */
export const ticketStepsSchema = z.object({ steps: z.array(ticketStepSchema).min(1).max(200) });

/** `ready`: bump only what is finished. Without it, as a screen from before sends it, everything left becomes ready too. */
export const bumpTicketSchema = z.object({ ready: z.boolean().default(false) });

export const cantMakeSchema = z.object({
  id: uuidSchema,
  reason: z.string().trim().min(1, 'Say why').max(200),
  /** Mark the menu item sold out at this location too. */
  soldOut: z.boolean().default(false),
});
export type CantMake = z.infer<typeof cantMakeSchema>;
export const withdrawAskSchema = z.object({ id: uuidSchema });

/**
 * What a tap in HQ does to one item (`hq-kitchen.ts`): a step of the kitchen screen or its undo, "Can't make this", or that it
 * can be made after all. The kitchen screen has an address of its own for each.
 */
export const hqKitchenStepSchema = z.union([
  z
    .object({ lineId: uuidSchema, from: z.enum(KITCHEN_STATES), to: z.enum(KITCHEN_STATES) })
    .refine(
      ({ from, to }) =>
        [...KITCHEN_STEPS, ...TICKET_STEPS].some(([a, b]) => a === from && b === to),
      'The kitchen cannot do that step',
    ),
  z.object({ lineId: uuidSchema, ask: cantMakeSchema }),
  z.object({ lineId: uuidSchema, withdraw: uuidSchema }),
]);
export type HqKitchenStep = z.infer<typeof hqKitchenStepSchema>;
export const hqKitchenStepsSchema = z.object({
  steps: z.array(hqKitchenStepSchema).min(1).max(200),
});

/** One card of the kitchen's start page: tickets of the current trading day. */
export const stationNumbersSchema = z.object({
  /** Null: tickets without a station. */
  stationId: uuidSchema.nullable(),
  new: z.number().int(),
  preparing: z.number().int(),
  /** Everything on it is ready, and something is not served yet; closed bills are left out. */
  ready: z.number().int(),
  /** Not done after `KITCHEN_LATE_MINUTES`. */
  urgent: z.number().int(),
  /** Still on the board from an earlier trading day, to make or to bump: in none of the numbers above. */
  older: z.number().int(),
});
export type StationNumbers = z.infer<typeof stationNumbersSchema>;

// ─── the till ───────────────────────────────────────────────────────────────

/** Bring items to the table, or say that they were not. Without `lineIds`: everything that is ready. */
export const serveItemsSchema = z
  .object({ served: z.boolean(), lineIds: z.array(uuidSchema).min(1).max(200).optional() })
  .refine((b) => b.served || b.lineIds, 'Name the items that were not served');
export type ServeItems = z.infer<typeof serveItemsSchema>;

export const keepItemSchema = z.object({ askId: uuidSchema });

export const kitchenAlertBillSchema = z.object({
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  /** Closed bills are here only for food that became ready after they were paid. */
  status: z.enum(['open', 'paid']),
  tableId: uuidSchema.nullable(),
  tableName: z.string().nullable(),
  orderType: maybeOrderType,
  online: z.boolean(),
  /** Whose table it is: they get the alert. Takeaway, delivery and online orders alert everybody. */
  serverMembershipId: uuidSchema.nullable(),
  ready: z.array(
    z.object({
      lineId: uuidSchema,
      name: z.string(),
      quantity: z.number().int(),
      readyAt: z.string(),
    }),
  ),
  asks: z.array(
    z.object({
      lineId: uuidSchema,
      name: z.string(),
      quantity: z.number().int(),
      ask: kitchenAskSchema,
    }),
  ),
});
export type KitchenAlertBill = z.infer<typeof kitchenAlertBillSchema>;

export const kitchenAlertsSchema = z.object({
  /** The server's clock, which the times below are of. */
  now: z.string(),
  /** Food that was ready before this gives no alert, only the mark. */
  signedInAt: z.string(),
  bills: z.array(kitchenAlertBillSchema),
  /** Kitchen tickets and receipts that did not come out; null where no Relay prints. */
  failedPrints: z.number().int().nullable(),
});
export type KitchenAlerts = z.infer<typeof kitchenAlertsSchema>;

// ─── failed prints ──────────────────────────────────────────────────────────

export const failedPrintSchema = z.object({
  id: uuidSchema,
  kind: z.enum(['kitchen', 'receipt']),
  /** "#14 Grill", "Receipt #14". */
  title: z.string(),
  printerName: z.string(),
  orderNumber: z.number().int().nullable(),
  tableName: z.string().nullable(),
  /** When it should have come out. */
  at: z.string(),
  error: z.string().nullable(),
});
export type FailedPrint = z.infer<typeof failedPrintSchema>;
export const failedPrintsSchema = z.object({ prints: z.array(failedPrintSchema) });
export const retryPrintsSchema = z.object({ ids: z.array(uuidSchema).min(1).max(200) });
export const retriedPrintsSchema = failedPrintsSchema.extend({
  /** Queued now. The others were retried on another till, or have nothing left to print. */
  retried: z.number().int(),
});
export type RetriedPrints = z.infer<typeof retriedPrintsSchema>;

// ─── voids the kitchen asked for ────────────────────────────────────────────

/** Who stood behind a void, for a report's "Approved by" column: the manager, or the kitchen that could not make it. */
export const voidApproval = (v: {
  approvedByName?: string | null;
  askedByName?: string | null;
}): string | null =>
  v.askedByName ? `Asked by the kitchen (${v.askedByName})` : (v.approvedByName ?? null);
