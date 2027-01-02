import { z } from 'zod';
import { type Permission } from './enums';
import { NOTIFICATION_PERMISSIONS } from './notifications';
import { type Feature } from './plans';
import { REPORTS, type ReportKey } from './report-schemas';

/**
 * Every page of HQ a person can open from the sidebar, with who may open it. The sidebar shows only these, HQ's server
 * refuses the address to anyone else (`requirePageAccess`), and an API test asks each page's own data as every role, so
 * the three cannot drift. Detail pages (`/inventory/:id`) are not listed: the API guards their data.
 */
export interface HqPage {
  /** Kept in `page_favourites`: never rename one. */
  key: string;
  label: string;
  /** `:locationId` is filled with the venue HQ is on. */
  path: string;
  /** Any one of these opens the page; empty = everyone signed in to HQ. */
  permissions: readonly Permission[];
  /** Also needs access to the whole business: someone limited to one location is refused. */
  businessWide?: boolean;
  /**
   * Any one of these opens it too, also for someone limited to one location, for a part of the page. Its loader asks only for
   * that part.
   */
  partFor?: readonly Permission[];
  /** What the plan must include to use it; without it the sidebar shows a lock that leads to the plan page. */
  feature?: Feature;
}

export const HQ_PAGES = [
  // Operations
  { key: 'overview', label: 'Dashboard', path: '/', permissions: [] },
  {
    key: 'online-orders',
    label: 'Online orders',
    path: '/online-orders',
    permissions: ['pos:use'],
    feature: 'storefront',
  },
  // The bell's list. What is in it follows the reader's permissions, like the page each one leads to.
  {
    key: 'notifications',
    label: 'Notifications',
    path: '/notifications',
    permissions: NOTIFICATION_PERMISSIONS,
  },
  // What happens at the tables now; the same right as the tablets' floor.
  { key: 'live-floor', label: 'Live floor', path: '/floor', permissions: ['pos:use'] },
  // View only; an open drawer's expected cash is for those who may run its X report.
  {
    key: 'live-shifts',
    label: 'Live shifts',
    path: '/shifts',
    permissions: ['shifts:manage'],
  },
  // Every order, to look up. View only.
  { key: 'orders', label: 'Orders', path: '/orders', permissions: ['reports:read'] },
  // Voids, refunds and sync problems a manager signs off: for those who may approve them.
  {
    key: 'order-audit',
    label: 'Order audit',
    path: '/orders/audit',
    permissions: ['orders:void'],
  },
  { key: 'tables', label: 'Tables', path: '/tables', permissions: ['location:manage'] },
  {
    key: 'qr-codes',
    label: 'QR codes',
    path: '/qr-codes',
    permissions: ['storefront:manage'],
    businessWide: true,
    feature: 'storefront',
  },
  // Customers
  {
    key: 'customers',
    label: 'Customers',
    path: '/customers',
    permissions: ['customers:manage'],
  },
  {
    key: 'customer-segments',
    label: 'Segments',
    path: '/customers/segments',
    permissions: ['customers:manage'],
  },
  {
    key: 'guest-credit',
    label: 'Guest credit',
    path: '/guest-credit',
    permissions: ['customers:manage'],
  },
  { key: 'invoices', label: 'Invoices', path: '/invoices', permissions: ['invoices:view'] },
  {
    key: 'quotations',
    label: 'Quotations',
    path: '/quotations',
    permissions: ['quotations:manage'],
  },
  // Menus
  {
    key: 'menu-items',
    label: 'Menu builder',
    path: '/menu',
    permissions: ['menu:manage'],
    businessWide: true,
  },
  {
    key: 'menu-modifiers',
    label: 'Modifiers',
    path: '/menu/modifiers',
    permissions: ['menu:manage'],
    businessWide: true,
  },
  {
    key: 'menu-setup',
    label: 'Categories & tax',
    path: '/menu/setup',
    permissions: ['menu:manage'],
    businessWide: true,
  },
  {
    key: 'menu-bulk',
    label: 'Bulk edit',
    path: '/menu/bulk',
    permissions: ['menu:manage'],
    businessWide: true,
  },
  {
    key: 'discounts',
    label: 'Discounts',
    path: '/menu/discounts',
    permissions: ['menu:manage'],
    businessWide: true,
  },
  // One location's: a manager of that location only may say what is sold out there.
  {
    key: 'item-availability',
    label: 'Item availability',
    path: '/menu/availability',
    permissions: ['menu:manage'],
  },
  {
    key: 'recipe-changes',
    label: 'Recipe changes',
    path: '/recipes/changes',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  // Kitchen
  {
    key: 'kitchen-orders',
    label: 'Kitchen orders',
    path: '/kitchen/orders',
    permissions: ['pos:use'],
  },
  {
    key: 'kitchen-display',
    label: 'Kitchen display',
    path: '/kitchen/display',
    permissions: ['pos:use'],
  },
  {
    key: 'kitchen-stations',
    label: 'Kitchen stations',
    path: '/kitchen',
    permissions: ['pos:use'],
  },
  // Inventory
  {
    key: 'inventory-dashboard',
    label: 'Dashboard',
    path: '/inventory/dashboard',
    permissions: ['inventory:dashboard'],
    feature: 'inventory',
  },
  {
    key: 'stock-items',
    label: 'Stock items',
    path: '/inventory',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'stock-categories',
    label: 'Categories',
    path: '/inventory/categories',
    permissions: ['inventory:categories'],
    feature: 'inventory',
  },
  {
    key: 'stock-places',
    label: 'Places',
    path: '/inventory/places',
    permissions: ['inventory:places'],
    feature: 'inventory',
  },
  {
    key: 'stock-counts',
    label: 'Counts',
    path: '/inventory/counts',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'inventory-closing',
    label: 'Daily closing',
    path: '/inventory/closing',
    permissions: ['inventory:closing'],
    feature: 'inventory',
  },
  {
    key: 'stock-waste',
    label: 'Waste',
    path: '/inventory/waste',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'stock-transfers',
    label: 'Transfers',
    path: '/inventory/transfers',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'stock-attention',
    label: 'Needs attention',
    path: '/inventory/attention',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  // Purchasing
  {
    key: 'purchase-orders',
    label: 'Purchase orders',
    path: '/purchasing',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'suppliers',
    label: 'Suppliers',
    path: '/purchasing/suppliers',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'supplier-bills',
    label: 'Bills',
    path: '/purchasing/bills',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  // Reports
  {
    key: 'reports',
    label: 'Reports',
    path: '/reports',
    permissions: ['reports:read', 'inventory:view'],
  },
  {
    key: 'report-sales',
    label: 'Sales summary',
    path: '/reports/sales',
    permissions: ['reports:read'],
  },
  {
    key: 'report-sales-items',
    label: 'Sales by item',
    path: '/reports/sales/items',
    permissions: ['reports:read'],
  },
  {
    key: 'report-sales-staff',
    label: 'Sales by staff',
    path: '/reports/sales/staff',
    permissions: ['reports:read'],
  },
  {
    key: 'report-sales-sections',
    label: 'Revenue by section',
    path: '/reports/sales/sections',
    permissions: ['reports:read'],
  },
  {
    key: 'report-sales-modifiers',
    label: 'Modifier sales',
    path: '/reports/sales/modifiers',
    permissions: ['reports:read'],
  },
  {
    key: 'report-payments',
    label: 'Payments',
    path: '/reports/payments',
    permissions: ['reports:read'],
  },
  {
    key: 'report-covers',
    label: 'Covers & table turns',
    path: '/reports/operations',
    permissions: ['reports:read'],
  },
  {
    key: 'report-kitchen',
    label: 'Kitchen times',
    path: '/reports/operations/kitchen',
    permissions: ['reports:read'],
  },
  {
    key: 'report-voids',
    label: 'Voids & refunds',
    path: '/reports/operations/voids',
    permissions: ['reports:read'],
  },
  {
    key: 'report-complimentary',
    label: 'Complimentary',
    path: '/reports/operations/complimentary',
    permissions: ['reports:read'],
  },
  {
    key: 'report-discounts',
    label: 'Discounts given',
    path: '/reports/operations/discounts',
    permissions: ['reports:read'],
  },
  {
    key: 'report-table-orders',
    label: 'Table orders',
    path: '/reports/operations/table-orders',
    permissions: ['reports:table_orders'],
    feature: 'storefront',
  },
  {
    key: 'report-reprints',
    label: 'Kitchen reprints',
    path: '/reports/operations/reprints',
    permissions: ['reports:kitchen_reprints'],
  },
  {
    key: 'report-customer-ledger',
    label: 'Customer ledger',
    path: '/reports/customer-ledger',
    permissions: ['reports:customer_ledger'],
    businessWide: true,
  },
  {
    key: 'report-supplier-aging',
    label: 'Supplier bills by age',
    path: '/reports/supplier-aging',
    permissions: ['reports:supplier_aging'],
    feature: 'inventory',
  },
  {
    key: 'report-write-offs',
    label: 'Write-off register',
    path: '/reports/write-offs',
    permissions: ['reports:write_offs'],
    businessWide: true,
  },
  {
    key: 'report-staff-credit',
    label: 'Staff credit report',
    path: '/reports/staff-credit',
    permissions: ['reports:staff_credit'],
    businessWide: true,
  },
  {
    key: 'report-credit-transfers',
    label: 'Credit transfers',
    path: '/reports/credit-transfers',
    permissions: ['reports:credit_transfers', 'credit:transfer'],
    businessWide: true,
  },
  {
    key: 'report-inventory',
    label: 'Inventory reports',
    path: '/reports/inventory',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'report-purchasing',
    label: 'Purchasing spend',
    path: '/reports/purchasing',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'report-no-cost',
    label: 'Items without a cost',
    path: '/reports/items-without-cost',
    permissions: ['inventory:view'],
    feature: 'inventory',
  },
  {
    key: 'report-labour',
    label: 'Labour',
    path: '/reports/labour',
    permissions: ['reports:read'],
  },
  // Finance
  {
    key: 'expenses',
    label: 'Expenses',
    path: '/finance/expenses',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'accounts',
    label: 'Chart of accounts',
    path: '/finance/accounts',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'journal',
    label: 'Journal',
    path: '/finance/journal',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'general-ledger',
    label: 'General ledger',
    path: '/finance/ledger',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'trial-balance',
    label: 'Trial balance',
    path: '/finance/trial-balance',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'profit-loss',
    label: 'Profit & loss',
    path: '/finance/profit-loss',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'balance-sheet',
    label: 'Balance sheet',
    path: '/finance/balance-sheet',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'cash-flow',
    label: 'Cash flow',
    path: '/finance/cash-flow',
    permissions: ['finance:cash_flow'],
    businessWide: true,
  },
  {
    key: 'transfer',
    label: 'Transfer balances',
    path: '/finance/transfer',
    permissions: ['finance:transfer'],
    businessWide: true,
  },
  {
    key: 'fixed-assets',
    label: 'Fixed assets',
    path: '/finance/assets',
    permissions: ['assets:view'],
    businessWide: true,
  },
  {
    key: 'bank',
    label: 'Bank & payouts',
    path: '/finance/bank',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'bank-match',
    label: 'Match statement',
    path: '/finance/bank/match',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'sales-tax',
    label: 'Sales tax',
    path: '/finance/sales-tax',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'tips',
    label: 'Tips',
    path: '/finance/tips',
    permissions: ['finance:view'],
    businessWide: true,
  },
  {
    key: 'month-end',
    label: 'Month end',
    path: '/finance/close',
    permissions: ['finance:view'],
    businessWide: true,
  },
  // Staff
  { key: 'staff', label: 'Staff', path: '/staff', permissions: ['staff:manage'] },
  { key: 'roles', label: 'Roles', path: '/staff/roles', permissions: ['staff:manage'] },
  {
    key: 'staff-credit',
    label: 'Staff credit',
    path: '/staff/credit',
    permissions: ['staff_credit:manage'],
    businessWide: true,
  },
  {
    key: 'job-roles',
    label: 'Job roles',
    path: '/staff/job-roles',
    permissions: ['staff:manage', 'location:manage', 'payroll:run'],
  },
  {
    key: 'rota',
    label: 'Rota',
    path: '/rota',
    permissions: ['staff:schedule', 'time:approve', 'payroll:run'],
  },
  {
    key: 'timesheets',
    label: 'Timesheets',
    path: '/timesheets',
    permissions: ['time:approve', 'payroll:run', 'staff:manage'],
  },
  // Everyone sees their own leave; the API adds other people's only for those who decide it.
  { key: 'leave', label: 'Leave', path: '/leave', permissions: [] },
  {
    key: 'payroll',
    label: 'Payroll',
    path: '/payroll',
    permissions: ['payroll:run'],
    businessWide: true,
    feature: 'payroll',
  },
  // Devices. Sync and updates carry no lock: a Relay already paired keeps working whatever the plan.
  { key: 'devices', label: 'Devices', path: '/devices', permissions: ['devices:manage'] },
  {
    key: 'relay-sync',
    label: 'Relay sync',
    path: '/devices/sync',
    permissions: ['devices:manage'],
  },
  {
    key: 'relay-updates',
    label: 'Relay updates',
    path: '/devices/updates',
    permissions: ['devices:manage'],
  },
  {
    key: 'relay-pair',
    label: 'Pair a Relay',
    path: '/devices/relay',
    permissions: ['devices:manage'],
    feature: 'relay',
  },
  {
    key: 'printers',
    label: 'Printers',
    path: '/devices/printers',
    permissions: ['devices:manage'],
  },
  // Settings
  {
    key: 'settings',
    label: 'Taxes & currency',
    path: '/settings',
    permissions: ['business:manage'],
    businessWide: true,
    // Its second currency: whoever types the day's rate, also from one venue.
    partFor: ['currency:rate'],
  },
  {
    key: 'receipts',
    label: 'Receipts',
    path: '/settings/receipts',
    permissions: ['business:manage'],
    businessWide: true,
  },
  {
    key: 'invoice-settings',
    label: 'Invoices',
    path: '/settings/invoices',
    permissions: ['business:manage'],
    businessWide: true,
  },
  { key: 'locations', label: 'Locations', path: '/locations', permissions: ['location:manage'] },
  {
    key: 'storefront',
    label: 'Storefront',
    path: '/locations/:locationId/storefront',
    permissions: ['storefront:manage'],
    businessWide: true,
    feature: 'storefront',
  },
  {
    key: 'waiters-bills',
    label: 'Waiters’ bills',
    path: '/locations/:locationId/bills',
    permissions: ['location:manage'],
  },
  {
    key: 'labour-rules',
    label: 'Labour rules',
    path: '/locations/:locationId/labour',
    permissions: ['location:manage', 'payroll:run'],
  },
  {
    key: 'inventory-method',
    label: 'Inventory method',
    path: '/settings/inventory-method',
    permissions: ['inventory:method'],
    businessWide: true,
    feature: 'inventory',
  },
  { key: 'plan', label: 'Plan & billing', path: '/settings/plan', permissions: [] },
  { key: 'profile', label: 'Your profile', path: '/settings/profile', permissions: [] },
] as const satisfies readonly HqPage[];

export type HqPageKey = (typeof HQ_PAGES)[number]['key'];
export const HQ_PAGE_KEYS = HQ_PAGES.map((p) => p.key) as [HqPageKey, ...HqPageKey[]];
export const hqPageKeySchema = z.enum(HQ_PAGE_KEYS);
export const hqPage = (key: HqPageKey): HqPage => HQ_PAGES.find((p) => p.key === key)!;

/** What decides which pages someone may open: their role's permissions and whether they are limited to one location. */
export interface PageViewer {
  permissions: readonly string[];
  locationId: string | null;
}

export const canOpenPage = (page: HqPage, who: PageViewer): boolean => {
  const mayAny = (list: readonly Permission[]) => list.some((p) => who.permissions.includes(p));
  const whole = page.permissions.length === 0 || mayAny(page.permissions);
  return (whole && !(page.businessWide && who.locationId !== null)) || mayAny(page.partFor ?? []);
};

/** Whether a report on the hub opens for someone: a card must never lead to a page that refuses them. */
export const canOpenReport = (key: ReportKey, who: PageViewer): boolean => {
  const path = REPORTS.find((r) => r.key === key)!.path.split('?')[0];
  const page = HQ_PAGES.find((p) => p.path === path);
  return page !== undefined && canOpenPage(page, who);
};

export const pageFavouritesSchema = z.object({ keys: z.array(hqPageKeySchema) });

/**
 * The live counts beside sidebar pages, for one location or everywhere the person may look; null = not theirs to see.
 * `offlineDevices` leaves out tablets at a location with a Relay: they talk to it, so the cloud cannot tell.
 */
export const navCountsSchema = z.object({
  lowStock: z.number().int().nullable(),
  ordersToReview: z.number().int().nullable(),
  offlineDevices: z.number().int().nullable(),
  /** Guest credit accounts over their limit. */
  creditOverLimit: z.number().int().nullable(),
  /** Write-offs waiting for a second person: for those who may agree. */
  writeOffsWaiting: z.number().int().nullable(),
  transfersWaiting: z.number().int().nullable(),
  /** Quotations with a yes whose draft invoice nobody issued yet. */
  quotationsToInvoice: z.number().int().nullable(),
  /** Businesses whose second currency has a rate from more than a day ago. */
  oldRates: z.number().int().nullable(),
  /** What is new to this person in the bell, at every location they may see; it stops counting at 100. */
  notifications: z.number().int().nullable(),
});
export type NavCounts = z.infer<typeof navCountsSchema>;
