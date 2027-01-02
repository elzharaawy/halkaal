import { z } from 'zod';
import { divRoundHalfEven, STOCK_BASE_UNITS } from './quantity';
import { uuidSchema } from './schemas';

/**
 * Where stock is inside a venue (docs/phase-8-plan.md §6): "Main store", a kitchen, a bar. Quantities are kept per place, the
 * value and the average cost per venue, so moving stock between places posts nothing.
 */

export const STORAGE_PLACE_KINDS = ['store', 'kitchen'] as const;
export type StoragePlaceKind = (typeof STORAGE_PLACE_KINDS)[number];
export const STORAGE_PLACE_KIND_LABEL: Record<StoragePlaceKind, string> = {
  store: 'Store',
  kitchen: 'Kitchen',
};
export const MAX_STORAGE_PLACES = 20;
export const MAX_PLACE_MOVE_LINES = 100;

export const STORAGE_PLACE_CHANGES = [
  'added',
  'renamed',
  'kind_changed',
  'archived',
  'restored',
  'receiving_set',
  'sales_set',
  'station_set',
] as const;
export type StoragePlaceChangeKind = (typeof STORAGE_PLACE_CHANGES)[number];

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Type a name')
  .max(40)
  .transform((n) => n.replace(/\s+/g, ' '));

export const storagePlaceInputSchema = z.object({
  name: nameSchema,
  kind: z.enum(STORAGE_PLACE_KINDS),
});
export const storagePlaceUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    kind: z.enum(STORAGE_PLACE_KINDS).optional(),
    isActive: z.boolean().optional(),
    /** Give it a mark; the place that had it loses it. A mark is only ever given to another place, never taken away. */
    isReceiving: z.literal(true).optional(),
    isSalesDefault: z.literal(true).optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to change');
/** Null: sales of the station take from the place marked for sales without a station. */
export const stationPlaceInputSchema = z.object({
  stationId: uuidSchema,
  placeId: uuidSchema.nullable(),
});

export const storagePlaceSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  kind: z.enum(STORAGE_PLACE_KINDS),
  isActive: z.boolean(),
  isReceiving: z.boolean(),
  isSalesDefault: z.boolean(),
  /** Stock items it holds some of. */
  items: z.number().int(),
  /** Stock items below zero there: sold without a move, or a count is missing. */
  below: z.number().int(),
  /** Its quantities at the venue's average cost. The places add up to the venue's stock value to the cent. */
  valueMinor: z.number().int(),
});
export type StoragePlace = z.infer<typeof storagePlaceSchema>;

export const placeMoveSchema = z.object({
  id: uuidSchema,
  fromPlaceId: uuidSchema,
  fromPlaceName: z.string(),
  toPlaceId: uuidSchema,
  toPlaceName: z.string(),
  note: z.string().nullable(),
  byName: z.string(),
  occurredAt: z.string(),
  lines: z.array(
    z.object({
      stockItemId: uuidSchema,
      name: z.string(),
      baseUnit: z.enum(STOCK_BASE_UNITS),
      qtyMilli: z.number().int(),
    }),
  ),
});
export type PlaceMove = z.infer<typeof placeMoveSchema>;
export const placeMovesSchema = z.object({ moves: z.array(placeMoveSchema) });
export const placeMoveInputSchema = z.object({
  /** Made by the form: a move sent twice is done once. */
  id: uuidSchema,
  fromPlaceId: uuidSchema,
  toPlaceId: uuidSchema,
  lines: z
    .array(z.object({ stockItemId: uuidSchema, qtyMilli: z.number().int().positive() }))
    .min(1)
    .max(MAX_PLACE_MOVE_LINES),
  note: z.string().trim().max(200).nullish(),
});
export type PlaceMoveInput = z.infer<typeof placeMoveInputSchema>;

export const storagePlaceChangeSchema = z.object({
  id: uuidSchema,
  kind: z.enum(STORAGE_PLACE_CHANGES),
  before: z.string().nullable(),
  after: z.string().nullable(),
  station: z.string().nullable(),
  byName: z.string(),
  at: z.string(),
});
export type StoragePlaceChange = z.infer<typeof storagePlaceChangeSchema>;

export const storagePlacesSchema = z.object({
  locationId: uuidSchema,
  places: z.array(storagePlaceSchema),
  stations: z.array(z.object({ id: uuidSchema, name: z.string(), placeId: uuidSchema.nullable() })),
  /** The venue's stock value, added up without places: theirs must equal it. */
  stockValueMinor: z.number().int(),
  changes: z.array(storagePlaceChangeSchema),
});
export type StoragePlaces = z.infer<typeof storagePlacesSchema>;

/** What a history row says. */
export function storagePlaceChangeText(c: StoragePlaceChange): string {
  switch (c.kind) {
    case 'added':
      return `${c.after} added`;
    case 'renamed':
      return `${c.before} renamed to ${c.after}`;
    case 'kind_changed':
      return `${c.after}`;
    case 'archived':
      return `${c.before} archived`;
    case 'restored':
      return `${c.after} restored`;
    case 'receiving_set':
      return `Deliveries arrive in ${c.after} (before: ${c.before})`;
    case 'sales_set':
      return `Sales without a station take from ${c.after} (before: ${c.before})`;
    case 'station_set':
      return `Station ${c.station} takes from ${c.after ?? 'the usual place'} (before: ${c.before ?? 'the usual place'})`;
  }
}

/**
 * A venue's stock value of one item divided over its places by what each holds. Every place gets its quantity at the average
 * cost, rounded; what rounding leaves goes to the place holding most, so the places add up to the value exactly. Without a
 * quantity (nothing on hand, or below zero) there is no average cost: the place holding most has it all.
 */
export function splitValueByPlace(
  valueMinor: number,
  places: readonly { placeId: string; qtyMilli: number }[],
): Map<string, number> {
  const out = new Map<string, number>();
  if (places.length === 0) return out;
  const total = places.reduce((s, p) => s + p.qtyMilli, 0);
  const most = places.reduce((a, b) => (b.qtyMilli > a.qtyMilli ? b : a));
  let left = valueMinor;
  for (const p of places) {
    const v =
      total > 0
        ? Number(divRoundHalfEven(BigInt(valueMinor) * BigInt(p.qtyMilli), BigInt(total)))
        : 0;
    out.set(p.placeId, v);
    left -= v;
  }
  out.set(most.placeId, out.get(most.placeId)! + left);
  return out;
}
