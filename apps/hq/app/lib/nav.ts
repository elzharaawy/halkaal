import {
  canOpenPage,
  hqPage,
  type Feature,
  type HqPage,
  type HqPageKey,
  type NavCounts,
  type PageViewer,
} from '@tably/domain';
import {
  BookUser,
  ChartColumn,
  Flame,
  Landmark,
  LayoutDashboard,
  Package,
  Settings2,
  Tablet,
  Truck,
  Users,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import { matchPath } from 'react-router';

/**
 * The sidebar: module, page group, page (never deeper). Pages and who may open them are `HQ_PAGES` in `@tably/domain`;
 * a page left out of here fails `nav.test.ts`.
 */
type Group = { label: string; pages: readonly HqPageKey[] };
interface Module {
  key: string;
  label: string;
  icon: LucideIcon;
  items: readonly (HqPageKey | Group)[];
}

export const NAV: readonly Module[] = [
  {
    key: 'operations',
    label: 'Operations',
    icon: LayoutDashboard,
    items: [
      'overview',
      'notifications',
      'live-floor',
      'live-shifts',
      'orders',
      'order-audit',
      'online-orders',
      'tables',
      'qr-codes',
    ],
  },
  {
    key: 'menus',
    label: 'Menus',
    icon: Utensils,
    items: [
      'menu-items',
      'menu-bulk',
      'item-availability',
      'menu-modifiers',
      'recipe-changes',
      'menu-setup',
      'discounts',
    ],
  },
  {
    key: 'kitchen',
    label: 'Kitchen',
    icon: Flame,
    items: ['kitchen-orders', 'kitchen-display', 'kitchen-stations'],
  },
  {
    key: 'customers',
    label: 'Customers',
    icon: BookUser,
    items: ['customers', 'customer-segments', 'guest-credit', 'quotations', 'invoices'],
  },
  {
    key: 'inventory',
    label: 'Inventory',
    icon: Package,
    items: [
      'inventory-dashboard',
      'stock-items',
      'stock-categories',
      'stock-places',
      'stock-counts',
      'inventory-closing',
      'stock-waste',
      'stock-transfers',
      'stock-attention',
    ],
  },
  {
    key: 'purchasing',
    label: 'Purchasing',
    icon: Truck,
    items: ['purchase-orders', 'suppliers', 'supplier-bills'],
  },
  {
    key: 'reports',
    label: 'Reports',
    icon: ChartColumn,
    items: [
      'reports',
      {
        label: 'Sales',
        pages: [
          'report-sales',
          'report-sales-items',
          'report-sales-staff',
          'report-sales-sections',
          'report-sales-modifiers',
          'report-payments',
        ],
      },
      {
        label: 'Operations',
        pages: [
          'report-covers',
          'report-kitchen',
          'report-voids',
          'report-complimentary',
          'report-discounts',
          'report-table-orders',
          'report-reprints',
        ],
      },
      { label: 'Inventory', pages: ['report-inventory', 'report-purchasing', 'report-no-cost'] },
      {
        label: 'Finance',
        pages: [
          'report-customer-ledger',
          'report-supplier-aging',
          'report-write-offs',
          'report-credit-transfers',
          'report-staff-credit',
        ],
      },
      'report-labour',
    ],
  },
  {
    key: 'finance',
    label: 'Finance',
    icon: Landmark,
    items: [
      'expenses',
      'fixed-assets',
      {
        label: 'Books',
        pages: ['accounts', 'journal', 'general-ledger', 'trial-balance', 'transfer'],
      },
      { label: 'Statements', pages: ['profit-loss', 'balance-sheet', 'cash-flow'] },
      { label: 'Bank, tax & tips', pages: ['bank', 'bank-match', 'sales-tax', 'tips'] },
      'month-end',
    ],
  },
  {
    key: 'staff',
    label: 'Staff',
    icon: Users,
    items: [
      'staff',
      'roles',
      'job-roles',
      'rota',
      'timesheets',
      'leave',
      'payroll',
      'staff-credit',
    ],
  },
  {
    key: 'devices',
    label: 'Devices',
    icon: Tablet,
    items: ['devices', 'printers', 'relay-sync', 'relay-updates', 'relay-pair'],
  },
  {
    key: 'settings',
    label: 'Settings',
    icon: Settings2,
    items: [
      'settings',
      'receipts',
      'second-currency',
      'invoice-settings',
      'locations',
      'storefront',
      'waiters-bills',
      'labour-rules',
      'inventory-method',
      'plan',
      'profile',
    ],
  },
];

/** Other words people type for a page. */
const KEYWORDS: Partial<Record<HqPageKey, string>> = {
  'cash-flow': 'cash in out money statement bank opening closing',
  transfer: 'quick transfer move balances between accounts equity',
  overview: 'overview home',
  notifications: 'activity alerts bell news unread',
  'live-floor': 'live monitor tables seated covers bill requested move table',
  'live-shifts': 'cash drawer cash-up till float over short',
  orders: 'bills checks history search',
  'order-audit': 'inbox voids refunds sync problems sign off approve',
  'online-orders': 'pickup',
  tables: 'floor plan areas seats',
  'qr-codes': 'print code scan online menu table',
  'item-availability': 'sold out 86 out of stock',
  'kitchen-orders': 'tickets pass start cooking mark ready mark served preparing',
  'kitchen-display': 'kds screen bump recall timers full screen',
  'kitchen-stations': 'stations grill pasta pizza bar cold sold out 86 needs attention',
  'menu-items': 'dishes prices recipes',
  'menu-bulk': 'prices many items price increase percent tax station',
  'menu-setup': 'stations courses kitchen alcohol',
  discounts: 'promotions staff limit percent off regular guest manager',
  customers: 'crm guests regulars contacts loyalty visits',
  'customer-segments': 'groups crm regulars vip lapsed marketing offers consent',
  'guest-credit': 'house account tab debt owes receivable pay later limit',
  quotations: 'offer quote estimate catering accept proposal',
  invoices: 'billing catering credit note customers owe receivable pdf',
  'inventory-dashboard': 'stock overview value low suppliers orders',
  'inventory-closing': 'end of day count station kitchen close',
  'stock-items': 'ingredients low stock',
  'stock-categories': 'groups dry goods meats rename merge',
  'stock-places': 'storage places main store kitchen bar station fridge move stock',
  'stock-transfers': 'stock sent received between locations',
  'recipe-changes': 'history versions ingredients',
  'stock-counts': 'stocktake inventory count',
  'supplier-bills': 'payables invoices expenses',
  'report-inventory': 'stock value usage theoretical actual waste price changes',
  'report-purchasing': 'suppliers bought deliveries spend',
  'report-no-cost': 'missing cost health margin recipe',
  'report-sales-sections': 'area patio bar takeaway delivery',
  'report-sales-modifiers': 'extras options add-ons',
  'report-labour': 'labor hours cost',
  'report-complimentary': 'comps free on the house gift discount',
  'report-discounts': 'promotions money off 4900',
  'report-table-orders': 'qr code scan waiter requests accepted rejected',
  'report-reprints': 'kitchen ticket printed again lost printer twice late',
  'report-write-offs': 'bad debt written off give up owed approve second person 6600',
  'report-credit-transfers': 'move debt between customers staff somebody else pays approve',
  'report-staff-credit': 'employee owed by staff opening closing wages repaid 1060',
  'staff-credit': 'employee account tab debt owes meals limit wages repay',
  'report-customer-ledger':
    'accounts receivable statement opening closing balance guest credit owed 1050',
  'report-supplier-aging': 'accounts payable ap aging ageing overdue late unpaid payments 2300',
  'report-payments': 'transactions refunds card cash tips',
  expenses: 'costs spending receipts paid outs',
  'fixed-assets': 'equipment furniture depreciation value machines sold scrapped 1500 1590',
  'profit-loss': 'p&l income statement',
  bank: 'deposits card payouts cash',
  'bank-match': 'reconcile reconciliation',
  'month-end': 'close lock period export quickbooks accountant',
  staff: 'employees people pin',
  roles: 'permissions access rights manager owner bookkeeper',
  rota: 'schedule roster shifts',
  timesheets: 'attendance hours clock overtime',
  leave: 'time off vacation pto sick holiday',
  payroll: 'wages pay run',
  devices: 'terminals tablets kitchen screens pairing',
  printers: 'receipt printer kitchen tickets test print escpos epson paper',
  receipts: 'receipt logo footer address tax number bill printing',
  settings: 'business name tax id company',
  'second-currency': 'somali shilling sos exchange rate bills receipts',
  'invoice-settings': 'bank details how to pay invoice number terms due days',
  'inventory-method': 'accounting cost of sales recipe simple audit food cost',
  locations: 'venues time zone',
  storefront: 'website pickup hours',
  'waiters-bills': 'protect other waiters tables change another server bill pin',
  'labour-rules': 'labor overtime minimum wage breaks',
  plan: 'subscription invoices upgrade',
  profile: 'my account name change password',
};

/** Which live count sits beside which page, and its unit. Low stock says so, as a bare number would not. */
const COUNTS: Partial<Record<HqPageKey, { of: keyof NavCounts; unit: string; show: boolean }>> = {
  'stock-items': { of: 'lowStock', unit: 'low', show: true },
  'guest-credit': { of: 'creditOverLimit', unit: 'over the limit', show: false },
  quotations: { of: 'quotationsToInvoice', unit: 'to invoice', show: false },
  'report-write-offs': { of: 'writeOffsWaiting', unit: 'waiting', show: false },
  'report-credit-transfers': { of: 'transfersWaiting', unit: 'waiting', show: false },
  'second-currency': { of: 'oldRates', unit: 'old rate', show: false },
  'online-orders': { of: 'ordersToReview', unit: 'to review', show: false },
  devices: { of: 'offlineDevices', unit: 'offline', show: false },
};

export interface NavPage {
  key: HqPageKey;
  label: string;
  to: string;
  /** "Finance · Books": where it sits, for search results. */
  place: string;
  icon: LucideIcon;
  /** Outside the plan: the page shows how to upgrade, or what was kept there from before to view and export. */
  locked: boolean;
  count: { n: number; unit: string; show: boolean } | null;
}
export type NavItem = NavPage | { label: string; pages: NavPage[] };
export interface NavModule {
  key: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
}

export interface NavInput {
  viewer: PageViewer;
  /** The plan's features; null when the plan could not be read (nothing is locked then). */
  features: readonly Feature[] | null;
  /** The venue pages about one location open; null = none yet, and those pages are left out. */
  venueId: string | null;
  counts: NavCounts | null;
}

/** The sidebar one person sees: pages their role cannot use are gone, and so are groups left empty. */
export function navFor({ viewer, features, venueId, counts }: NavInput): NavModule[] {
  const build = (key: HqPageKey, place: string, icon: LucideIcon): NavPage[] => {
    const page: HqPage = hqPage(key);
    const perVenue = page.path.includes(':locationId');
    if (!canOpenPage(page, viewer) || (perVenue && !venueId)) return [];
    const badge = COUNTS[key];
    const n = badge ? (counts?.[badge.of] ?? 0) : 0;
    const outside = !!page.feature && features !== null && !features.includes(page.feature);
    // Guests already waiting are never put behind a lock (the storefront left the plan with orders open).
    const locked = outside && !(key === 'online-orders' && n > 0);
    return [
      {
        key,
        label: page.label,
        to: page.path.replace(':locationId', venueId ?? ''),
        place,
        icon,
        locked,
        count: badge && n > 0 && !locked ? { n, unit: badge.unit, show: badge.show } : null,
      },
    ];
  };
  return NAV.map(({ items, ...m }) => ({
    ...m,
    items: items.flatMap((item): NavItem[] => {
      if (typeof item === 'string') return build(item, m.label, m.icon);
      const pages = item.pages.flatMap((k) => build(k, `${m.label} · ${item.label}`, m.icon));
      // One page left in a group: no point in opening the group for it.
      return pages.length > 1 ? [{ label: item.label, pages }] : pages;
    }),
  })).filter((m) => m.items.length > 0);
}

export const pagesOf = (item: NavItem | NavModule): NavPage[] =>
  'items' in item ? item.items.flatMap(pagesOf) : 'pages' in item ? item.pages : [item];

/** Pages that open from another section's address. */
const ALSO: readonly { path: string; key: HqPageKey }[] = [
  { path: '/recipes', key: 'menu-items' },
  { path: '/finance/manual', key: 'journal' },
  { path: '/customers/:customerId/statement', key: 'report-customer-ledger' },
];

/** The page an address belongs to: itself, or the page a detail screen (`/purchasing/:id`) was opened from. */
export function currentPage(pathname: string): HqPageKey | null {
  let best: { key: HqPageKey; length: number } | null = null;
  const all = [
    ...NAV.flatMap((m) => m.items)
      .flatMap((i) => (typeof i === 'string' ? [i] : i.pages))
      .map((key) => ({ key, path: hqPage(key).path })),
    ...ALSO,
  ];
  for (const { key, path } of all)
    if (matchPath({ path, end: path === '/' }, pathname) && path.length > (best?.length ?? 0))
      best = { key, length: path.length };
  return best?.key ?? null;
}

/** The plan feature an address belongs to (its page's; recipes are inventory opened from the menu). */
export const featureOf = (pathname: string): Feature | null => {
  if (pathname.startsWith('/recipes/')) return 'inventory';
  const key = currentPage(pathname);
  return (key && hqPage(key).feature) ?? null;
};

/** Pages whose name, place or other names hold every word typed; names that start with it come first. */
export function searchPages(modules: readonly NavModule[], query: string): NavPage[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const rank = (p: NavPage) => {
    const label = p.label.toLowerCase();
    return label.startsWith(q) ? 0 : words.some((w) => label.includes(w)) ? 1 : 2;
  };
  return modules
    .flatMap(pagesOf)
    .filter((p) => {
      const text = `${p.label} ${p.place} ${KEYWORDS[p.key] ?? ''}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .toSorted((a, b) => rank(a) - rank(b));
}
