import { z } from 'zod';
import { ORDER_LIST_STATUSES } from './order-list';
import { ORDER_TYPES } from './order-types';
import { uuidSchema } from './schemas';

/**
 * HQ's one search (the top bar). Pages are found in the browser; orders, menu items, stock items and customers come from
 * `POST /businesses/:id/search`. It is a POST so that what somebody types, which may be a guest's name or phone number,
 * travels in the body: addresses are written to logs.
 */

/** Rows shown of each kind. */
export const HQ_SEARCH_SHOWN = 5;

export const hqSearchInputSchema = z.object({
  q: z.string().trim().min(1).max(60),
  /** Where HQ is: orders of this location come first, as numbers start again every day at every location. */
  locationId: uuidSchema.nullish(),
});
export type HqSearchInput = z.infer<typeof hqSearchInputSchema>;

/** The first rows and how many there are; null = not for this person, or not in the plan. */
const found = <T extends z.ZodType>(row: T) =>
  z.object({ rows: z.array(row), total: z.number().int() }).nullable();

export const hqSearchSchema = z.object({
  orders: found(
    z.object({
      id: uuidSchema,
      orderNumber: z.number().int(),
      tradingDay: z.string(),
      locationName: z.string(),
      type: z.enum(ORDER_TYPES),
      tableName: z.string().nullable(),
      status: z.enum(ORDER_LIST_STATUSES),
      /** Its items went onto another bill: closed (`void`), but nobody cancelled it. */
      joined: z.boolean(),
    }),
  ),
  menuItems: found(
    z.object({
      id: uuidSchema,
      name: z.string(),
      categoryName: z.string(),
      isActive: z.boolean(),
    }),
  ),
  stockItems: found(z.object({ id: uuidSchema, name: z.string(), isActive: z.boolean() })),
  /** The end of the phone number tells two people of one name apart; nothing else about them is sent. */
  customers: found(z.object({ id: uuidSchema, name: z.string(), phoneEnd: z.string().nullable() })),
});
export type HqSearch = z.infer<typeof hqSearchSchema>;

/**
 * An order number typed as "12" or "#12". At most five digits: numbers start again every day, and a longer one is part of a
 * phone number, which must not become part of a database query (a failed one is logged with its values).
 */
export function orderNumberOf(q: string): number | null {
  const n = /^#?\s*(\d{1,5})$/.exec(q.trim())?.[1];
  return n ? Number(n) : null;
}

/** Rows whose text has every word typed: names that start with it first, archived ones last, then by name. */
export function nameMatches<T>(
  rows: readonly T[],
  q: string,
  of: (row: T) => { name: string; also?: string | null; archived?: boolean },
): T[] {
  const query = q.trim().toLowerCase();
  const words = query.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return rows
    .map((row) => {
      const { name, also, archived } = of(row);
      const low = name.toLowerCase();
      const hay = `${low} ${also?.toLowerCase() ?? ''}`;
      if (!words.every((w) => hay.includes(w))) return null;
      return { row, low, rank: (archived ? 2 : 0) + (low.startsWith(query) ? 0 : 1) };
    })
    .filter((x) => x !== null)
    .toSorted((a, b) => a.rank - b.rank || a.low.localeCompare(b.low))
    .map((x) => x.row);
}
