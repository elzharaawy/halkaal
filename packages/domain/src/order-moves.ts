import { z } from 'zod';
import { approvalSchema } from './payments';
import { uuidSchema } from './schemas';

/*
 * Tables and waiters (docs/phase-10-plan.md, part 2): moving a table, joining bills, moving items, handing a bill over, and
 * opening a protected one with a manager's PIN. Each is one record, kept for good. The id is the tablet's, made when its
 * dialog opens: the same action sent again answers what the first did.
 */

/** Relays before it do none of this, and do not protect a waiter's bills. */
export const ORDER_MOVES_RELAY_VERSION = '0.1.11';

export const ORDER_MOVE_KINDS = ['table', 'merge', 'items', 'hand_over', 'unlock'] as const;
export type OrderMoveKind = (typeof ORDER_MOVE_KINDS)[number];

const version = z.number().int();

/** Move an open order to a free table. HQ before 0.1.11 sends no id. */
export const moveOrderSchema = z.object({
  id: uuidSchema.optional(),
  tableId: uuidSchema,
  version: version.optional(),
});
export type MoveOrder = z.infer<typeof moveOrderSchema>;

/** Join this bill into another, which keeps its number, table and waiter. */
export const mergeOrderSchema = z.object({
  id: uuidSchema,
  toOrderId: uuidSchema,
  version,
  toVersion: version,
});
export type MergeOrder = z.infer<typeof mergeOrderSchema>;

/** Move items to another open bill (`toOrderId`), or to a free table as a new one (`tableId`, with some of the guests). */
export const moveItemsSchema = z
  .object({
    id: uuidSchema,
    version,
    lines: z
      .array(z.object({ lineId: uuidSchema, quantity: z.number().int().min(1).max(999) }))
      .min(1, 'Choose what to move')
      .max(200),
    toOrderId: uuidSchema.optional(),
    toVersion: version.optional(),
    tableId: uuidSchema.optional(),
    covers: z.number().int().min(1).max(100).default(1),
  })
  .refine((b) => (b.toOrderId === undefined) !== (b.tableId === undefined), {
    message: 'Choose a free table or another bill',
    path: ['toOrderId'],
  })
  .refine((b) => b.toOrderId === undefined || b.toVersion !== undefined, {
    message: 'Say which version of the other bill you saw',
    path: ['toVersion'],
  });
export type MoveItems = z.infer<typeof moveItemsSchema>;

/** Give a bill to another waiter. */
export const handOverSchema = z.object({ id: uuidSchema, version, membershipId: uuidSchema });
export type HandOver = z.infer<typeof handOverSchema>;

/** Open another waiter's bill for a while with a manager's PIN. */
export const unlockOrderSchema = z.object({ approval: approvalSchema });
export const unlockedSchema = z.object({ until: z.string() });
export type Unlocked = z.infer<typeof unlockedSchema>;

/** The first print of a paid receipt; sent again with the same id it is still the first. */
export const receiptPrintingSchema = z.object({ printId: uuidSchema.optional() });

/** One of these actions, as it is kept and as a Relay sends it. */
export const orderMoveSchema = z.object({
  id: uuidSchema,
  kind: z.enum(ORDER_MOVE_KINDS),
  /** The bill it was done on: for a join the one that went, for items the one they came from. */
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  toOrderId: uuidSchema.nullable(),
  toOrderNumber: z.number().int().nullable(),
  fromTableId: uuidSchema.nullable(),
  fromTableName: z.string().nullable(),
  toTableId: uuidSchema.nullable(),
  toTableName: z.string().nullable(),
  /** Whose bill it was, and whose it became (`hand_over`). */
  fromMembershipId: uuidSchema.nullable(),
  fromName: z.string().nullable(),
  toMembershipId: uuidSchema.nullable(),
  toName: z.string().nullable(),
  /** What was moved (`merge`, `items`). */
  items: z.array(z.object({ name: z.string(), quantity: z.number().int() })),
  /** The manager whose PIN opened the bill (`unlock`). */
  approvedByName: z.string().nullable(),
  /** What was asked for: the same id with something else in it is another action. */
  content: z.string().max(20_000),
  byMembershipId: uuidSchema.nullable(),
  byName: z.string(),
  happenedAt: z.string(),
});
export type OrderMove = z.infer<typeof orderMoveSchema>;
