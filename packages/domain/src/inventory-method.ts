import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * How the cost of food reaches a business's books (docs/phase-8-plan.md §9): with each sale (Recipe), with each move from a
 * store to a kitchen (Simple), or with each full count (Audit).
 */
export const INVENTORY_METHODS = ['recipe', 'simple', 'audit'] as const;
export type InventoryMethod = (typeof INVENTORY_METHODS)[number];
export const INVENTORY_METHOD_LABEL: Record<InventoryMethod, string> = {
  recipe: 'Recipe',
  simple: 'Simple',
  audit: 'Audit',
};

export const METHOD_CHANGE_STATUSES = ['scheduled', 'applied', 'cancelled', 'missed'] as const;
export type MethodChangeStatus = (typeof METHOD_CHANGE_STATUSES)[number];
/** A change whose counts are not there this many days after its first day does not happen. */
export const METHOD_CHANGE_GRACE_DAYS = 7;

const daySchema = z.iso.date();

export const methodChangeInputSchema = z.object({
  method: z.enum(INVENTORY_METHODS),
  /** The first day of a coming month. */
  firstDay: daySchema,
});

const changeSchema = z.object({
  id: uuidSchema,
  from: z.enum(INVENTORY_METHODS),
  to: z.enum(INVENTORY_METHODS),
  firstDay: daySchema,
  status: z.enum(METHOD_CHANGE_STATUSES),
  byName: z.string(),
  createdAt: z.string(),
  endedByName: z.string().nullable(),
  endedAt: z.string().nullable(),
});
export type MethodChange = z.infer<typeof changeSchema>;

export const inventoryMethodPageSchema = z.object({
  businessId: uuidSchema,
  method: z.enum(INVENTORY_METHODS),
  /** The first day of the method in use; null when it never changed. */
  since: daySchema.nullable(),
  change: changeSchema
    .extend({
      /** The day every place is counted for, under the old method. */
      lastDay: daySchema,
      /** The last day it can still happen. */
      until: daySchema,
      /** The books of the old month are locked, and the change has to post there. */
      locked: z.boolean(),
      venues: z.array(
        z.object({
          locationId: uuidSchema,
          name: z.string(),
          /** The last day is over there. */
          over: z.boolean(),
          posted: z.number().int(),
          of: z.number().int(),
          /** Places without a posted closing for the last day. */
          missing: z.array(z.string()),
          relayBehind: z.boolean(),
        }),
      ),
    })
    .nullable(),
  history: z.array(changeSchema),
  /** What a change can start on. */
  firstDays: z.array(daySchema),
  /** Why Simple cannot be chosen yet, per venue. */
  notReadyForSimple: z.array(
    z.object({ locationId: uuidSchema, name: z.string(), problems: z.array(z.string()) }),
  ),
});
export type InventoryMethodPage = z.infer<typeof inventoryMethodPageSchema>;
