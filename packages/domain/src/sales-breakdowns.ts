import { z } from 'zod';
import { filesTotal, moneyCell, numberCell, rowOf, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';

/** Sales by the part of the venue they were made in, and what modifiers add. Both after refunds, before tax. */

const cents = z.number().int();
const count = z.number().int();
const header = {
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: z.string(),
  to: z.string(),
};

export const SECTION_KINDS = [
  'area',
  'no_table',
  'takeaway',
  'delivery',
  'online',
  'invoice',
] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];
/** Bills that were not at a table are sections of their own, so the report adds up to all sales. */
export const SECTION_LABEL: Record<Exclude<SectionKind, 'area'>, string> = {
  no_table: 'No table',
  takeaway: 'Takeaway',
  delivery: 'Delivery',
  online: 'Online orders',
  invoice: 'Invoices',
};

export const sectionSalesSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  kind: z.enum(SECTION_KINDS),
  /** The floor area as it was named when the bill was made, or what stands in for one. */
  name: z.string(),
  orders: count,
  covers: count,
  /** After refunds; the sections add up to the sales summary's. The averages are of this, like the summary's. */
  netMinor: cents,
  taxMinor: cents,
});
export type SectionSales = z.infer<typeof sectionSalesSchema>;

export const sectionReportSchema = z.object({
  ...header,
  sections: z.array(sectionSalesSchema),
  netMinor: cents,
  taxMinor: cents,
});
export type SectionReport = z.infer<typeof sectionReportSchema>;

export const modifierSalesSchema = z.object({
  optionId: uuidSchema,
  name: z.string(),
  groupName: z.string(),
  /** How many were sold; refunded ones and ones given free left out. */
  units: count,
  /** What it added to the price of those, before tax. */
  extraMinor: cents,
});
export type ModifierSales = z.infer<typeof modifierSalesSchema>;

export const modifierReportSchema = z.object({
  ...header,
  modifiers: z.array(modifierSalesSchema),
  /** Net sales of the same days, to weigh the extras against. */
  netMinor: cents,
});
export type ModifierReport = z.infer<typeof modifierReportSchema>;

const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);
/** Rounded average, or null of nothing. */
export const averageOf = (minor: number, n: number): number | null =>
  n > 0 ? Math.round(minor / n) : null;
const averageCell = (minor: number, n: number) => {
  const a = averageOf(minor, n);
  return a === null ? '' : moneyCell(a);
};

export function sectionTables(r: SectionReport): ReportTable[] {
  const s = r.sections;
  const orders = sum(s, (x) => x.orders);
  const covers = sum(s, (x) => x.covers);
  return [
    {
      title: 'Revenue by section',
      head: [
        'Section',
        'Location',
        'Orders',
        'Covers',
        'Net',
        'Tax',
        'Average order',
        'Average per cover',
      ],
      rows: [
        ...s.map((x) =>
          rowOf(
            x.name,
            x.locationName,
            numberCell(x.orders),
            numberCell(x.covers),
            moneyCell(x.netMinor),
            moneyCell(x.taxMinor),
            averageCell(x.netMinor, x.orders),
            averageCell(x.netMinor, x.covers),
          ),
        ),
        filesTotal(
          'Total',
          '',
          numberCell(orders),
          numberCell(covers),
          moneyCell(r.netMinor),
          moneyCell(r.taxMinor),
          averageCell(r.netMinor, orders),
          averageCell(r.netMinor, covers),
        ),
      ],
    },
  ];
}

export function modifierTables(r: ModifierReport): ReportTable[] {
  return [
    {
      title: 'Modifier sales',
      head: ['Modifier', 'Group', 'Sold', 'Extra revenue', 'Average extra'],
      rows: [
        ...r.modifiers.map((m) =>
          rowOf(
            m.name,
            m.groupName,
            numberCell(m.units),
            moneyCell(m.extraMinor),
            averageCell(m.extraMinor, m.units),
          ),
        ),
        filesTotal(
          'Total',
          '',
          numberCell(sum(r.modifiers, (m) => m.units)),
          moneyCell(sum(r.modifiers, (m) => m.extraMinor)),
          '',
        ),
      ],
    },
  ];
}
