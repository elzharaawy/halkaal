import type { StorefrontSettings, TablePlan } from '@tably/domain';

export interface CodeCard {
  key: string;
  title: string;
  /** What the guest reads under the code. */
  hint: string;
  url: string;
}

type Place = Pick<StorefrontSettings, 'locationName'> & { slug: string };
type Seat = Pick<TablePlan['tables'][number], 'id' | 'name' | 'area'>;

/**
 * One code for the location and one per table. A table's carries the table's id, not its name: renaming the table
 * keeps the printed code right, and ordering from the table can use the same codes later.
 */
export function codeCards(site: string, place: Place, tables: readonly Seat[]): CodeCard[] {
  const page = `${site}/${encodeURIComponent(place.slug)}`;
  return [
    {
      key: 'location',
      title: place.locationName,
      hint: 'Scan for our menu and pickup orders',
      url: page,
    },
    ...tables.map((t) => ({
      key: t.id,
      title: `Table ${t.name}`,
      hint: 'Scan to see our menu',
      url: `${page}?table=${t.id}`,
    })),
  ];
}
