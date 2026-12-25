import { schema } from '@tably/db/pg';
import { and, eq, exists, gt, isNotNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../db';

const { locations, stockCounts, stockItems, stockLevels } = schema;

/** What a location holds of an item; one that never moved there has no level: none. */
export const onHandMilli = sql<number>`coalesce(${stockLevels.qtyMilli}, 0)`.mapWith(Number);

/** On `stock_items`: a level belongs to one item at one location, and may not exist yet. */
export const levelHere = and(
  eq(stockLevels.stockItemId, stockItems.id),
  eq(stockLevels.locationId, locations.id),
);

/**
 * Below par at a location, for a query of `stock_items` joined to the business's `locations` and left-joined to
 * `stock_levels` (`levelHere`). An item without a level has none left once the location's first count is posted, also
 * when it was never delivered; before that Tably does not know what is on the shelf.
 */
export const isLow = (tx: Tx) =>
  and(
    eq(stockItems.isActive, true),
    gt(stockItems.parMilli, 0),
    sql`${onHandMilli} < ${stockItems.parMilli}`,
    or(
      isNotNull(stockLevels.stockItemId),
      exists(
        tx
          .select({ id: stockCounts.id })
          .from(stockCounts)
          .where(
            and(
              eq(stockCounts.locationId, locations.id),
              eq(stockCounts.kind, 'first'),
              eq(stockCounts.status, 'posted'),
            ),
          ),
      ),
    ),
  );
