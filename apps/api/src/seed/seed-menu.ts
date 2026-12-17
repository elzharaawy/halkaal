import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const {
  accounts,
  taxCategories,
  kitchenStations,
  menuCategories,
  menuItems,
  modifierGroups,
  modifierOptions,
  itemModifierGroups,
} = schema;

interface DemoItem {
  name: string;
  price: number;
  station: 'Kitchen' | 'Bar';
  description?: string;
  groups?: string[];
}

const GROUPS: { name: string; min: number; max: number; options: [string, number][] }[] = [
  {
    name: 'Extras',
    min: 0,
    max: 3,
    options: [
      ['Extra parmesan', 100],
      ['Fresh chilli', 50],
      ['Truffle shavings', 300],
    ],
  },
  {
    name: 'Pasta size',
    min: 1,
    max: 1,
    options: [
      ['Regular', 0],
      ['Large', 300],
    ],
  },
  {
    name: 'Pizza toppings',
    min: 0,
    max: 3,
    options: [
      ['Pepperoni', 150],
      ['Mushrooms', 100],
      ['Olives', 100],
      ['Extra mozzarella', 150],
    ],
  },
  {
    name: 'Glass size',
    min: 1,
    max: 1,
    options: [
      ['175ml', 0],
      ['250ml', 200],
    ],
  },
];

const MENU: { category: string; revenueCode: string; items: DemoItem[] }[] = [
  {
    category: 'Starters',
    revenueCode: '4000',
    items: [
      {
        name: 'Bruschetta',
        price: 650,
        station: 'Kitchen',
        description: 'Tomato, basil, grilled sourdough',
      },
      {
        name: 'Burrata',
        price: 900,
        station: 'Kitchen',
        description: 'With roasted peppers',
        groups: ['Extras'],
      },
    ],
  },
  {
    category: 'Mains',
    revenueCode: '4000',
    items: [
      { name: 'Cacio e pepe', price: 1350, station: 'Kitchen', groups: ['Pasta size', 'Extras'] },
      { name: 'Lasagne al forno', price: 1450, station: 'Kitchen', groups: ['Extras'] },
      { name: 'Pizza Margherita', price: 1100, station: 'Kitchen', groups: ['Pizza toppings'] },
      { name: 'Grilled sea bass', price: 1800, station: 'Kitchen' },
    ],
  },
  {
    category: 'Desserts',
    revenueCode: '4000',
    items: [{ name: 'Tiramisu', price: 650, station: 'Kitchen' }],
  },
  {
    category: 'Drinks',
    revenueCode: '4010',
    items: [
      { name: 'Espresso', price: 250, station: 'Bar' },
      { name: 'House red wine', price: 600, station: 'Bar', groups: ['Glass size'] },
      { name: 'San Pellegrino', price: 350, station: 'Bar' },
    ],
  },
];

/**
 * A small demo menu for the seeded business. Skips if the business already has categories, so
 * re-running the seed never duplicates or overwrites what someone has edited in HQ.
 * Runs as the schema owner (bypasses RLS), like the rest of the seed.
 */
export async function seedDemoMenu(db: Db, orgId: string, businessId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: menuCategories.id })
      .from(menuCategories)
      .where(eq(menuCategories.businessId, businessId))
      .limit(1);
    if (existing.length > 0) return false;

    const accountRows = await tx.select().from(accounts).where(eq(accounts.businessId, businessId));
    const accountByCode = new Map(accountRows.map((a) => [a.code, a.id]));

    const taxes = await tx
      .insert(taxCategories)
      .values([
        { orgId, businessId, name: 'Standard 20%', rateBps: 2000 },
        { orgId, businessId, name: 'Reduced 5%', rateBps: 500 },
        { orgId, businessId, name: 'Zero 0%', rateBps: 0 },
      ])
      .returning();
    const standard = taxes.find((t) => t.rateBps === 2000)!.id;

    const stations = await tx
      .insert(kitchenStations)
      .values([
        { orgId, businessId, name: 'Kitchen', sortOrder: 0 },
        { orgId, businessId, name: 'Bar', sortOrder: 1 },
      ])
      .returning();
    const stationId = (name: string) => stations.find((s) => s.name === name)!.id;

    const groupIds = new Map<string, string>();
    for (const g of GROUPS) {
      const [row] = await tx
        .insert(modifierGroups)
        .values({ orgId, businessId, name: g.name, minSelect: g.min, maxSelect: g.max })
        .returning({ id: modifierGroups.id });
      groupIds.set(g.name, row!.id);
      await tx.insert(modifierOptions).values(
        g.options.map(([name, priceDeltaMinor], sortOrder) => ({
          orgId,
          groupId: row!.id,
          name,
          priceDeltaMinor,
          sortOrder,
        })),
      );
    }

    for (const [categoryIndex, c] of MENU.entries()) {
      const [category] = await tx
        .insert(menuCategories)
        .values({
          orgId,
          businessId,
          name: c.category,
          sortOrder: categoryIndex,
          revenueAccountId: accountByCode.get(c.revenueCode) ?? null,
        })
        .returning({ id: menuCategories.id });
      for (const [itemIndex, item] of c.items.entries()) {
        const [row] = await tx
          .insert(menuItems)
          .values({
            orgId,
            businessId,
            categoryId: category!.id,
            taxCategoryId: standard,
            stationId: stationId(item.station),
            name: item.name,
            description: item.description ?? null,
            basePriceMinor: item.price,
            sortOrder: itemIndex,
          })
          .returning({ id: menuItems.id });
        if (item.groups?.length) {
          await tx.insert(itemModifierGroups).values(
            item.groups.map((name, sortOrder) => ({
              orgId,
              itemId: row!.id,
              groupId: groupIds.get(name)!,
              sortOrder,
            })),
          );
        }
      }
    }
    return true;
  });
}
