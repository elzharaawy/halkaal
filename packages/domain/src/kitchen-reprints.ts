import { z } from 'zod';
import { reportHeader } from './operations-reports';
import { maybeOrderType, orderPlace } from './order-types';
import { numberCell, rowOf, timeCell, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';

/*
 * Kitchen tickets printed again (docs/phase-9-plan.md §6): who, when, why and which items. Only a Relay prints for the
 * kitchen, so only a Relay writes them. Printing again changes nothing: not the bill, not the stock, not the books.
 */

/** The first Relay that prints a ticket again from the till and records it. */
export const REPRINTS_RELAY_VERSION = '0.1.10';

export const REPRINT_REASONS = [
  'Ticket lost',
  'Cannot be read',
  'Printer problem',
  'Kitchen asked',
] as const;
/** The reason of a ticket the venue PC prints because its printer was off. */
export const DID_NOT_PRINT = 'Did not print';

export const reprintInputSchema = z.object({
  reason: z.string().trim().min(1, 'Say why').max(100),
});
export const reprintResultSchema = z.object({
  /** It had not come out of any printer before: the paper says PRINTED LATE. */
  hadNotPrinted: z.boolean(),
  printers: z.array(z.string()),
});
export type ReprintResult = z.infer<typeof reprintResultSchema>;

export const REPRINT_SOURCES = ['till', 'console'] as const;
/** What the Relay sends up. No item notes and no guest: nothing to clear later. */
export const kitchenReprintSchema = z.object({
  id: uuidSchema,
  ticketId: uuidSchema,
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  /** Null: takeaway or delivery. */
  tableName: z.string().nullable(),
  stationName: z.string().nullable(),
  items: z.array(z.object({ name: z.string(), quantity: z.number().int().positive() })).min(1),
  hadNotPrinted: z.boolean(),
  source: z.enum(REPRINT_SOURCES),
  reason: z.string().min(1).max(100),
  /** The tablet's name; null on the venue PC. */
  tabletName: z.string().nullable(),
});
export type KitchenReprint = z.infer<typeof kitchenReprintSchema>;

export const kitchenReprintsReportSchema = z.object({
  ...reportHeader,
  /** Kitchen tickets sent on these days, to compare with. */
  tickets: z.number().int(),
  printed: z.number().int(),
  hadPrinted: z.number().int(),
  late: z.number().int(),
  byPerson: z.array(
    z.object({ name: z.string(), hadPrinted: z.number().int(), late: z.number().int() }),
  ),
  rows: z.array(
    kitchenReprintSchema.omit({ items: true, ticketId: true }).extend({
      at: z.string(),
      timezone: z.string(),
      locationName: z.string(),
      /** "2 × Margherita, 1 × Diavola". */
      items: z.string(),
      byName: z.string(),
      /** Null while the order has not reached the cloud. */
      orderType: maybeOrderType,
      /** The order has not reached the cloud. */
      orderMissing: z.boolean(),
    }),
  ),
  /** Venues whose reprints are not listed: without a Relay (no kitchen printer), or with an older one. */
  noRelay: z.array(z.string()),
  oldRelay: z.array(z.string()),
});
export type KitchenReprintsReport = z.infer<typeof kitchenReprintsReportSchema>;

/** The report's figures from its rows. */
export function reprintsSummary(rows: KitchenReprintsReport['rows']) {
  const late = (list: typeof rows) => list.filter((r) => r.hadNotPrinted).length;
  const byPerson = [...new Set(rows.map((r) => r.byName))]
    .map((name) => {
      const mine = rows.filter((r) => r.byName === name);
      return { name, hadPrinted: mine.length - late(mine), late: late(mine) };
    })
    .sort(
      (a, b) =>
        b.hadPrinted + b.late - (a.hadPrinted + a.late) ||
        b.hadPrinted - a.hadPrinted ||
        a.name.localeCompare(b.name),
    );
  return {
    printed: rows.length,
    hadPrinted: rows.length - late(rows),
    late: late(rows),
    byPerson,
  };
}

export const reprintKind = (r: { hadNotPrinted: boolean }): string =>
  r.hadNotPrinted ? 'Printed late' : 'Reprint';
export const reprintPlace = (r: { tabletName: string | null }): string =>
  r.tabletName ?? 'Venue PC';

export const kitchenReprintTables = (r: KitchenReprintsReport): ReportTable[] => [
  {
    title: 'Kitchen reprints',
    head: [
      'Time',
      'Location',
      'Order',
      'Table',
      'Station',
      'Items',
      'Reason',
      'Who',
      'On',
      'Printed',
    ],
    rows: r.rows.map((x) =>
      rowOf(
        timeCell(x.at, x.timezone),
        x.locationName,
        numberCell(x.orderNumber),
        x.tableName ?? orderPlace({ type: x.orderType, tableName: null }),
        x.stationName ?? '',
        x.items,
        x.reason,
        x.byName,
        reprintPlace(x),
        reprintKind(x),
      ),
    ),
  },
  {
    title: 'By person',
    head: ['Who', 'Had printed before', 'Printed late'],
    rows: r.byPerson.map((p) => rowOf(p.name, numberCell(p.hadPrinted), numberCell(p.late))),
  },
];
