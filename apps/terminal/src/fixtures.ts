import { newId, type Floor, type PosMenu } from '@tably/domain';

/** A small menu and floor for tests: one taxed item with a required modifier, two tables. */
export function fixtures() {
  const tax = { id: newId(), name: 'Sales tax', ratePpm: 100_000 };
  const station = { id: newId(), name: 'Kitchen' };
  const size = { id: newId(), name: 'Large', priceDeltaMinor: 200 };
  const pizza = {
    id: newId(),
    name: 'Margherita',
    description: null,
    priceMinor: 1000,
    taxCategoryId: tax.id,
    stationId: station.id,
    modifierGroups: [
      {
        id: newId(),
        name: 'Size',
        minSelect: 1,
        maxSelect: 1,
        options: [{ id: size.id, name: size.name, priceDeltaMinor: size.priceDeltaMinor }],
      },
    ],
  };
  const water = {
    id: newId(),
    name: 'Water',
    description: null,
    priceMinor: 300,
    taxCategoryId: tax.id,
    stationId: null,
    modifierGroups: [],
  };
  const locationId = newId();
  const menu = {
    locationId,
    businessId: newId(),
    currency: 'USD',
    courseNames: ['Starters', 'Mains'],
    taxCategories: [tax],
    stations: [station],
    categories: [{ id: newId(), name: 'Food', items: [pizza, water] }],
  } as unknown as PosMenu;
  const t1 = newId();
  const t2 = newId();
  const table = (id: string, name: string) => ({
    id,
    name,
    area: 'Main',
    seats: 4,
    posX: 10,
    posY: 10,
    isActive: true,
    order: null,
  });
  const floor: Floor = { tables: [table(t1, '1'), table(t2, '2')], takeaways: [] };
  return { menu, floor, locationId, pizza, water, size, tables: { one: t1, two: t2 } };
}
