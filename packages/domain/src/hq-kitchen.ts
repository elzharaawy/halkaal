import { z } from 'zod';
import { hqKitchenStepSchema, hqKitchenStepsSchema, stationNumbersSchema } from './kitchen-states';
import { kitchenBoardSchema, kitchenTicketSchema, venueLinkSchema } from './order-schemas';
import { uuidSchema } from './schemas';

/*
 * HQ's kitchen pages (docs/design/kitchen): the kitchen screen's tickets, and the same taps, by somebody signed in to HQ.
 * Without a Relay the cloud makes the change. With one, only the Relay changes its tickets, so the cloud asks it in the
 * answer to its next batch, and the Relay's own event changes the ticket in the cloud.
 */

/** Relays before it do not know these requests. */
export const HQ_KITCHEN_RELAY_VERSION = '0.1.11';
/** How long the Relay has to answer a tap before HQ stops asking: a kitchen does not want yesterday's. */
export const HQ_KITCHEN_VALID_MS = 60_000;
/** After HQ last read the board, for this long the Relay syncs every other second instead of every 15. */
export const HQ_KITCHEN_WATCH_MS = 20_000;

export const HQ_KITCHEN_ACTIONS = ['steps', 'bump', 'served', 'recall'] as const;
export type HqKitchenAction = (typeof HQ_KITCHEN_ACTIONS)[number];
export const HQ_KITCHEN_STATUSES = ['waiting', 'done', 'refused', 'expired'] as const;
export type HqKitchenStatus = (typeof HQ_KITCHEN_STATUSES)[number];

/** Handed to the Relay with the answer to a batch; done once, by id. */
export const hqKitchenCommandSchema = z.object({
  id: uuidSchema,
  action: z.enum(HQ_KITCHEN_ACTIONS),
  /** Null for a recall: the Relay knows which ticket was finished last. */
  ticketId: uuidSchema.nullable(),
  steps: z.array(hqKitchenStepSchema).nullable(),
  by: z.object({ membershipId: uuidSchema, name: z.string() }),
});
export type HqKitchenCommand = z.infer<typeof hqKitchenCommandSchema>;

/** The Relay's word on one it was given. */
export const hqKitchenResultSchema = z.object({
  id: uuidSchema,
  status: z.enum(['done', 'refused']),
  detail: z.string().max(300).nullable(),
});
export type HqKitchenResult = z.infer<typeof hqKitchenResultSchema>;

/** A tap in HQ on its way to the Relay, or one that did not work out. */
export const hqKitchenAskedSchema = z.object({
  id: uuidSchema,
  action: z.enum(HQ_KITCHEN_ACTIONS),
  ticketId: uuidSchema.nullable(),
  status: z.enum(HQ_KITCHEN_STATUSES),
  /** Why the Relay did not do it. */
  detail: z.string().nullable(),
  createdAt: z.string(),
});
export type HqKitchenAsked = z.infer<typeof hqKitchenAskedSchema>;

/** The kitchen screen's board, and what only HQ shows. */
export const hqKitchenBoardSchema = kitchenBoardSchema.extend({
  now: z.string(),
  link: venueLinkSchema,
  /** The Relay here is from before HQ's taps: the pages only show. */
  relayTooOld: z.boolean(),
  /** When the Relay was last heard: how old the picture is while it is away. Null without a Relay, or one never heard. */
  relaySeenAt: z.string().nullable(),
  location: kitchenBoardSchema.shape.location.extend({ timezone: z.string() }),
  olderTicketIds: z.array(uuidSchema),
  numbers: z.array(stationNumbersSchema),
  /**
   * Finished today and not served yet, the longest wait first. As on the till, and unlike the numbers of the stations, food
   * that became ready after its bill was paid is here too.
   */
  readyTickets: z.array(kitchenTicketSchema),
  /** Finished and not bumped yet: still on the kitchen screen. Food of a closed bill may be here and not in `readyTickets`. */
  toBump: z.array(kitchenTicketSchema),
  /** Average ticket time today per station; null for tickets without one. */
  stationPace: z.array(
    z.object({ stationId: uuidSchema.nullable(), averageSeconds: z.number().int().nullable() }),
  ),
  soldOutItems: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      categoryName: z.string(),
      stationName: z.string().nullable(),
      since: z.string().nullable(),
    }),
  ),
  /** The latest tap per ticket that waits for the Relay, or was not done. */
  asked: z.array(hqKitchenAskedSchema),
});
export type HqKitchenBoard = z.infer<typeof hqKitchenBoardSchema>;

/**
 * A tap on HQ's kitchen pages, from the browser to HQ's own server, which makes the API call of it. Each names its
 * location: another tab may have switched to another one.
 */
export const hqKitchenTapSchema = z.discriminatedUnion('tap', [
  z.object({
    tap: z.literal('steps'),
    locationId: uuidSchema,
    ticketId: uuidSchema,
    ...hqKitchenStepsSchema.shape,
  }),
  z.object({ tap: z.literal('bump'), locationId: uuidSchema, ticketId: uuidSchema }),
  z.object({ tap: z.literal('served'), locationId: uuidSchema, ticketId: uuidSchema }),
  z.object({ tap: z.literal('recall'), locationId: uuidSchema }),
  z.object({
    tap: z.literal('sell'),
    locationId: uuidSchema,
    itemId: uuidSchema,
    isAvailable: z.boolean(),
  }),
]);
export type HqKitchenTap = z.infer<typeof hqKitchenTapSchema>;
