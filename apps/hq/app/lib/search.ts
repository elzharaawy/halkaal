import { ORDER_LIST_STATUS_LABEL, orderNumberOf, type HqSearch } from '@tably/domain';
import { BookUser, Package, Receipt, Utensils, type LucideIcon } from 'lucide-react';
import { shortDay } from './dashboard';
import { searchPages, type NavModule } from './nav';

/** Pages shown: the rest of the list is one more word away. */
const PAGES_SHOWN = 6;

export interface SearchHit {
  /** Unique in the list; also part of the element's id. */
  key: string;
  to: string;
  label: string;
  detail: string;
  icon: LucideIcon;
  /** Outside the plan. */
  locked?: boolean;
}
export interface SearchGroup {
  label: string;
  /** "First 5 of 12" when not all are shown. */
  more: string | null;
  hits: SearchHit[];
}

/** What this person may look for beside pages; the API checks it again. */
export function searchable(permissions: readonly string[], everywhere: boolean) {
  const has = (p: string) => permissions.includes(p);
  return {
    orders: has('pos:use') || has('reports:read'),
    items: (has('menu:manage') && everywhere) || has('inventory:view'),
    guests: has('customers:manage'),
  };
}
export type Searchable = ReturnType<typeof searchable>;

/** "Search orders, items, guests", or what of it there is for this person. */
export function searchPrompt(may: Searchable): string {
  const what = (['orders', 'items', 'guests'] as const).filter((k) => may[k]);
  return `Search ${what.length ? what.join(', ') : 'pages'}`;
}

/** Whether the text is worth asking the API about: two letters, or any order number. */
export const asksApi = (q: string, may: Searchable): boolean =>
  Object.values(may).some(Boolean) &&
  (q.trim().length >= 2 || (may.orders && orderNumberOf(q) !== null));

const group = <T>(
  label: string,
  found: { rows: T[]; total: number } | null | undefined,
  hit: (row: T) => SearchHit,
): SearchGroup[] =>
  found && found.rows.length > 0
    ? [
        {
          label,
          more:
            found.total > found.rows.length ? `First ${found.rows.length} of ${found.total}` : null,
          hits: found.rows.map(hit),
        },
      ]
    : [];

/**
 * Everything found, in the order shown. Pages come first and are there at once, so what is found later never moves the one
 * somebody is about to open.
 */
export function searchGroups({
  modules,
  q,
  found,
  here,
}: {
  modules: readonly NavModule[];
  q: string;
  found: HqSearch | null;
  /** The address HQ is on: a bill opens in the panel over it. */
  here: { pathname: string; search: string };
}): SearchGroup[] {
  const pages = searchPages(modules, q);
  const bill = (id: string) => {
    const query = new URLSearchParams(here.search);
    query.set('order', id);
    return `${here.pathname}?${query.toString()}`;
  };
  const archived = (isActive: boolean) => (isActive ? '' : ' · archived');
  return [
    ...group('Pages', { rows: pages.slice(0, PAGES_SHOWN), total: pages.length }, (p) => ({
      key: `page-${p.key}`,
      to: p.to,
      label: p.label,
      detail: p.place,
      icon: p.icon,
      locked: p.locked,
    })),
    ...group('Orders', found?.orders, (o) => ({
      key: `order-${o.id}`,
      to: bill(o.id),
      label: `Order #${o.orderNumber}`,
      detail: [
        shortDay(o.tradingDay),
        o.locationName,
        o.tableName ? `Table ${o.tableName}` : 'Takeaway',
        o.joined ? 'Joined into another bill' : ORDER_LIST_STATUS_LABEL[o.status],
      ].join(' · '),
      icon: Receipt,
    })),
    ...group('Menu items', found?.menuItems, (i) => ({
      key: `menu-${i.id}`,
      to: `/menu?item=${i.id}`,
      label: i.name,
      detail: `${i.categoryName}${archived(i.isActive)}`,
      icon: Utensils,
    })),
    ...group('Stock items', found?.stockItems, (i) => ({
      key: `stock-${i.id}`,
      to: `/inventory/${i.id}`,
      label: i.name,
      detail: `Stock item${archived(i.isActive)}`,
      icon: Package,
    })),
    ...group('Customers', found?.customers, (c) => ({
      key: `customer-${c.id}`,
      to: `/customers/${c.id}`,
      label: c.name,
      detail: c.phoneEnd ? `Phone ends in ${c.phoneEnd}` : 'No phone number',
      icon: BookUser,
    })),
  ];
}
