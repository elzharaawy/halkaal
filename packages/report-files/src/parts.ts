import {
  cashFlowTables,
  type CashFlowReport,
  balanceSheetTables,
  INVENTORY_REPORT_TABS,
  inventoryTables,
  itemsWithoutCostTables,
  monthLabel,
  profitLossTables,
  salesTaxTables,
  supplierAgingTables,
  type BalanceSheetReport,
  type InventoryReport,
  type InventoryReportTab,
  type ItemsWithoutCost,
  type ProfitLoss,
  type ReportHeader,
  type ReportTable,
  type SalesTaxReport,
  type SupplierAging,
} from '@tably/domain';
import { dayText, periodText, type ReportDocument } from './document';

/** What a report brings to its file; the business's name, logo and clock come from the `ReportHeader`. */
export type ReportParts = Pick<
  ReportDocument,
  'title' | 'location' | 'period' | 'filters' | 'notes' | 'tables'
>;

export const WHOLE_BUSINESS = 'Whole business';

/** One location by name, up to three of them, else how many. */
export function locationsText(names: readonly string[]): string {
  if (names.length === 0) return 'No locations';
  return names.length > 3 ? `${names.length} locations` : names.join(', ');
}

/** The reports over a range of trading days that say which locations they cover. */
export const rangeParts = (
  title: string,
  report: { from: string; to: string; locations: readonly { name: string }[] },
  tables: readonly ReportTable[],
  filters: readonly string[] = [],
): ReportParts => ({
  title,
  location: locationsText(report.locations.map((l) => l.name)),
  period: periodText(report.from, report.to),
  filters,
  tables,
});

export const inventoryParts = (
  report: InventoryReport,
  tab: InventoryReportTab,
  location: string,
): ReportParts => ({
  title: INVENTORY_REPORT_TABS.find((t) => t.key === tab)!.label,
  location,
  period: periodText(report.fromDay, report.toDay),
  // Stock value is what is on the shelves now, whatever the range.
  notes: tab === 'value' ? ['On hand and value as they are now, at average cost'] : [],
  tables: inventoryTables(report, tab),
});

export const itemsWithoutCostParts = (report: ItemsWithoutCost): ReportParts => ({
  title: 'Items without a cost',
  location: report.location.name,
  period: `As of ${dayText(report.day)}`,
  tables: itemsWithoutCostTables(report),
});

export const profitLossParts = (report: ProfitLoss, location: string): ReportParts => ({
  title: 'Profit and loss',
  location,
  period: periodText(report.from, report.to),
  tables: profitLossTables(report),
});

export const balanceSheetParts = (report: BalanceSheetReport): ReportParts => ({
  title: 'Balance sheet',
  location: WHOLE_BUSINESS,
  period: `As of ${dayText(report.asOf)}`,
  tables: balanceSheetTables(report),
});

export const cashFlowParts = (report: CashFlowReport): ReportParts => ({
  title: 'Cash flow',
  location: report.locationName ?? WHOLE_BUSINESS,
  period: periodText(report.from, report.to),
  filters: report.accounts
    .filter((a) => !a.included)
    .map((a) => `Not counted as cash: ${a.code} ${a.name}`),
  tables: cashFlowTables(report),
});

export const salesTaxParts = (report: SalesTaxReport): ReportParts => ({
  title: 'Sales tax',
  location: WHOLE_BUSINESS,
  period: monthLabel(report.month),
  tables: salesTaxTables(report),
});

export const supplierAgingParts = (report: SupplierAging): ReportParts => ({
  title: 'Supplier bills by age',
  location: locationsText(report.locations.map((l) => l.name)),
  period: `As of ${dayText(report.asOf)}`,
  tables: supplierAgingTables(report),
});

/** The report as a document, under the business's name and logo. */
export const reportDocument = (parts: ReportParts, header: ReportHeader): ReportDocument => ({
  ...parts,
  business: header.businessName,
  timezone: header.timezone,
  logo: header.logo === null ? null : Buffer.from(header.logo, 'base64'),
});
