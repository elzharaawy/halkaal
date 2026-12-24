import { z } from 'zod';
import { floorTableSchema, venueLinkSchema } from './order-schemas';
import { uuidSchema } from './schemas';

/** Where a line is: not sent yet, with the kitchen, or done on the kitchen screen. */
export const LINE_STAGES = ['held', 'cooking', 'ready'] as const;
export type LineStage = (typeof LINE_STAGES)[number];

export const liveFloorLineSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  quantity: z.number().int(),
  course: z.number().int(),
  stage: z.enum(LINE_STAGES),
  /** Sent to the kitchen, or done there; null while held. */
  since: z.string().nullable(),
});

export const liveFloorTableSchema = floorTableSchema.extend({
  order: floorTableSchema.shape.order
    .unwrap()
    .extend({
      version: z.number().int(),
      /** The furthest course sent to the kitchen, and when. */
      fired: z.object({ course: z.number().int(), at: z.string() }).nullable(),
      lines: z.array(liveFloorLineSchema),
    })
    .nullable(),
});
export type LiveFloorTable = z.infer<typeof liveFloorTableSchema>;

/** HQ's live floor: every table of a venue with what is happening at it. */
export const liveFloorSchema = z.object({
  tables: z.array(liveFloorTableSchema),
  courseNames: z.array(z.string()),
  /** From opening to paying, over today's bills at tables; null before the first. */
  averageTurnMinutes: z.number().int().nullable(),
  link: venueLinkSchema,
});
export type LiveFloor = z.infer<typeof liveFloorSchema>;

/** Move an open order to a free table. */
export const moveOrderSchema = z.object({
  tableId: uuidSchema,
  version: z.number().int().optional(),
});
