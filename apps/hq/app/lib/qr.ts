import type { StorefrontSettings, TableCodes, TablePlan } from '@tably/domain';

export interface CodeCard {
  key: string;
  title: string;
  /** What the guest reads under the code. */
  hint: string;
  url: string;
}

type Place = Pick<StorefrontSettings, 'locationName'> & { slug: string; pickupOrders: boolean };
type Seat = Pick<TablePlan['tables'][number], 'id' | 'name' | 'area'>;

/**
 * One code for the location and one per table. While the venue takes table orders, a table's holds its secret code, which
 * HQ can renew. Otherwise it holds the table's id and opens the menu only. Never the name: renaming a table keeps its code.
 */
export function codeCards(
  site: string,
  place: Place,
  tables: readonly Seat[],
  table: TableCodes,
): CodeCard[] {
  const page = `${site}/${encodeURIComponent(place.slug)}`;
  return [
    {
      key: 'location',
      title: place.locationName,
      hint: place.pickupOrders ? 'Scan for our menu and pickup orders' : 'Scan for our menu',
      url: page,
    },
    ...tables.map((t) => {
      const code = table.on ? table.codes.find((c) => c.tableId === t.id) : undefined;
      return {
        key: t.id,
        title: `Table ${t.name}`,
        hint: code ? 'Scan to order' : 'Scan to see our menu',
        url: code ? `${page}/t/${code.code}` : `${page}?table=${t.id}`,
      };
    }),
  ];
}
