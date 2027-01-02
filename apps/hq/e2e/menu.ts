import { expect, type APIRequestContext } from '@playwright/test';

/**
 * A small menu the e2e specs own, so they never depend on the demo menu: an "E2E" category with its own
 * items and modifier groups. Found by name and repaired on every call (active, base price, station, no
 * location override), so an item 86'd or re-priced by hand in the dev data cannot break a run, and runs
 * don't pile up categories.
 */
export const E2E_CATEGORY = 'E2E';

const ITEMS = {
  bruschetta: { name: 'E2E Bruschetta', priceMinor: 900, station: 'Kitchen', groups: [] },
  cacio: {
    name: 'E2E Cacio e pepe',
    priceMinor: 1800,
    station: 'Kitchen',
    groups: ['E2E size', 'E2E extras'],
  },
  lasagne: { name: 'E2E Lasagne', priceMinor: 1900, station: 'Kitchen', groups: [] },
  tiramisu: { name: 'E2E Tiramisu', priceMinor: 1000, station: 'Kitchen', groups: [] },
  espresso: { name: 'E2E Espresso', priceMinor: 400, station: 'Bar', groups: [] },
} as const;

const GROUPS = [
  {
    name: 'E2E size',
    minSelect: 1,
    maxSelect: 1,
    options: [
      { name: 'Regular', priceDeltaMinor: 0 },
      { name: 'Large', priceDeltaMinor: 400 },
    ],
  },
  {
    name: 'E2E extras',
    minSelect: 0,
    maxSelect: 2,
    options: [
      { name: 'Fresh chilli', priceDeltaMinor: 100 },
      { name: 'Extra pecorino', priceDeltaMinor: 150 },
    ],
  },
];

/** The demo business's sales tax: 8.875%. */
const TAX_PPM = 88_750;

export type E2eItemKey = keyof typeof ITEMS;
export type E2eItems = Record<E2eItemKey, { id: string; name: string; priceMinor: number }>;

interface Named {
  id: string;
  name: string;
  isActive: boolean;
}
interface BusinessMenu {
  taxCategories: (Named & { ratePpm: number })[];
  stations: Named[];
  categories: Named[];
  items: (Named & { categoryId: string })[];
  modifierGroups: (Named & { options: { id: string; name: string }[] })[];
}

/** Make sure the E2E menu exists and is sellable at the location; returns its items by key. */
export async function e2eMenu(
  request: APIRequestContext,
  api: string,
  owner: Record<string, string>,
  locationId: string,
): Promise<E2eItems> {
  const call = async <T>(method: string, url: string, data?: unknown): Promise<T> => {
    const res = await request.fetch(`${api}${url}`, { method, headers: owner, data });
    expect(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`).toBe(true);
    return (res.status() === 204 ? null : await res.json()) as T;
  };
  const { locations } = await call<{ locations: { id: string; businessId: string }[] }>(
    'GET',
    '/locations',
  );
  const businessId = locations.find((l) => l.id === locationId)!.businessId;
  const menu = await call<BusinessMenu>('GET', `/businesses/${businessId}/menu`);
  const biz = `/businesses/${businessId}`;

  const tax =
    menu.taxCategories.find((t) => t.isActive && t.ratePpm === TAX_PPM) ??
    (await call<Named>('POST', `${biz}/tax-categories`, {
      name: 'E2E sales tax',
      ratePpm: TAX_PPM,
    }));

  const station = async (name: string) => {
    const found = menu.stations.find((s) => s.name === name);
    if (!found) return (await call<Named>('POST', `${biz}/stations`, { name })).id;
    if (!found.isActive) await call('PATCH', `/stations/${found.id}`, { isActive: true });
    return found.id;
  };
  const stations = { Kitchen: await station('Kitchen'), Bar: await station('Bar') };

  const groups = new Map<string, string>();
  for (const def of GROUPS) {
    const found = menu.modifierGroups.find((g) => g.name === def.name);
    const body = {
      ...def,
      isActive: true,
      options: def.options.map((o) => ({
        ...o,
        id: found?.options.find((f) => f.name === o.name)?.id,
        isActive: true,
      })),
    };
    const saved = found
      ? await call<Named>('PUT', `/modifier-groups/${found.id}`, body)
      : await call<Named>('POST', `${biz}/modifier-groups`, body);
    groups.set(def.name, saved.id);
  }

  let category = menu.categories.find((c) => c.name === E2E_CATEGORY);
  if (!category)
    category = await call<Named>('POST', `${biz}/menu-categories`, { name: E2E_CATEGORY });
  else if (!category.isActive)
    await call('PATCH', `/menu-categories/${category.id}`, { isActive: true });

  const items = {} as E2eItems;
  for (const [key, def] of Object.entries(ITEMS) as [E2eItemKey, (typeof ITEMS)[E2eItemKey]][]) {
    const body = {
      categoryId: category.id,
      taxCategoryId: tax.id,
      stationId: stations[def.station],
      name: def.name,
      basePriceMinor: def.priceMinor,
      isActive: true,
      modifierGroupIds: def.groups.map((g) => groups.get(g)!),
    };
    const found = menu.items.find((i) => i.name === def.name && i.categoryId === category.id);
    const id = found
      ? (await call<Named>('PATCH', `/menu-items/${found.id}`, body), found.id)
      : (await call<Named>('POST', `${biz}/menu-items`, body)).id;
    // No price or availability override here: sellable at the base price, whatever was 86'd.
    await request.delete(`${api}/menu-items/${id}/overrides/${locationId}`, { headers: owner });
    items[key] = { id, name: def.name, priceMinor: def.priceMinor };
  }
  return items;
}
