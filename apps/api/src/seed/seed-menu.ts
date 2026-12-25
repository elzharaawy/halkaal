import { schema } from '@tably/db/pg';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db';

const {
  accounts,
  businesses,
  taxCategories,
  kitchenStations,
  menuCategories,
  menuItems,
  modifierGroups,
  modifierOptions,
  itemModifierGroups,
} = schema;

/** 8.875% (New York City) in parts per million. */
const SALES_TAX_PPM = 88_750;

/**
 * Demo prices are in cents and before tax. `was` is the earlier demo price (pence, from before the app
 * moved to US dollars): the seed only rewrites a price that still has that value, so it upgrades an
 * untouched demo menu in place and never overwrites anything edited in HQ.
 */
interface DemoItem {
  name: string;
  price: number;
  was: number;
  station: 'Kitchen' | 'Bar';
  description?: string;
  groups?: string[];
}

const GROUPS: {
  name: string;
  min: number;
  max: number;
  options: { name: string; delta: number; was: number }[];
}[] = [
  {
    name: 'Extras',
    min: 0,
    max: 3,
    options: [
      { name: 'Extra parmesan', delta: 200, was: 100 },
      { name: 'Fresh chilli', delta: 100, was: 50 },
      { name: 'Truffle shavings', delta: 500, was: 300 },
    ],
  },
  {
    name: 'Pasta size',
    min: 1,
    max: 1,
    options: [
      { name: 'Regular', delta: 0, was: 0 },
      { name: 'Large', delta: 400, was: 300 },
    ],
  },
  {
    name: 'Pizza toppings',
    min: 0,
    max: 3,
    options: [
      { name: 'Pepperoni', delta: 250, was: 150 },
      { name: 'Mushrooms', delta: 200, was: 100 },
      { name: 'Olives', delta: 200, was: 100 },
      { name: 'Extra mozzarella', delta: 250, was: 150 },
    ],
  },
  {
    name: 'Glass size',
    min: 1,
    max: 1,
    options: [
      { name: '5 oz', delta: 0, was: 0 },
      { name: '8 oz', delta: 300, was: 200 },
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
        price: 900,
        was: 650,
        station: 'Kitchen',
        description: 'Tomato, basil, grilled sourdough',
      },
      {
        name: 'Burrata',
        price: 1400,
        was: 900,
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
      {
        name: 'Cacio e pepe',
        price: 1800,
        was: 1350,
        station: 'Kitchen',
        groups: ['Pasta size', 'Extras'],
      },
      { name: 'Lasagne al forno', price: 1900, was: 1450, station: 'Kitchen', groups: ['Extras'] },
      {
        name: 'Pizza Margherita',
        price: 1600,
        was: 1100,
        station: 'Kitchen',
        groups: ['Pizza toppings'],
      },
      { name: 'Grilled sea bass', price: 2900, was: 1800, station: 'Kitchen' },
    ],
  },
  {
    category: 'Desserts',
    revenueCode: '4000',
    items: [{ name: 'Tiramisu', price: 1000, was: 650, station: 'Kitchen' }],
  },
  {
    category: 'Drinks',
    revenueCode: '4010',
    items: [
      { name: 'Espresso', price: 400, was: 250, station: 'Bar' },
      { name: 'House red wine', price: 1200, was: 600, station: 'Bar', groups: ['Glass size'] },
      { name: 'San Pellegrino', price: 500, was: 350, station: 'Bar' },
    ],
  },
];

export type DemoMenuResult = 'created' | 'updated' | 'unchanged';

/**
 * A small demo menu for the seeded business, in US dollars with 8.875% sales tax added on top.
 * Creates it when the business has no categories; otherwise only moves still-untouched demo prices
 * to the dollar values (see DemoItem). Idempotent. Runs as the schema owner (bypasses RLS).
 */
export async function seedDemoMenu(
  db: Db,
  orgId: string,
  businessId: string,
): Promise<DemoMenuResult> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: menuCategories.id })
      .from(menuCategories)
      .where(eq(menuCategories.businessId, businessId))
      .limit(1);

    if (existing.length > 0) {
      let changed = 0;
      for (const c of MENU) {
        for (const item of c.items) {
          const rows = await tx
            .update(menuItems)
            .set({ basePriceMinor: item.price })
            .where(
              and(
                eq(menuItems.businessId, businessId),
                eq(menuItems.name, item.name),
                eq(menuItems.basePriceMinor, item.was),
              ),
            )
            .returning({ id: menuItems.id });
          if (item.price !== item.was) changed += rows.length;
        }
      }
      for (const g of GROUPS) {
        const [group] = await tx
          .select({ id: modifierGroups.id })
          .from(modifierGroups)
          .where(and(eq(modifierGroups.businessId, businessId), eq(modifierGroups.name, g.name)));
        if (!group) continue;
        for (const o of g.options) {
          if (o.delta === o.was) continue;
          const rows = await tx
            .update(modifierOptions)
            .set({ priceDeltaMinor: o.delta })
            .where(
              and(
                eq(modifierOptions.groupId, group.id),
                eq(modifierOptions.name, o.name),
                eq(modifierOptions.priceDeltaMinor, o.was),
              ),
            )
            .returning({ id: modifierOptions.id });
          changed += rows.length;
        }
      }
      // The glass sizes were 175ml/250ml before the move to US measures.
      const [glass] = await tx
        .select({ id: modifierGroups.id })
        .from(modifierGroups)
        .where(
          and(eq(modifierGroups.businessId, businessId), eq(modifierGroups.name, 'Glass size')),
        );
      if (glass) {
        for (const [from, to] of [
          ['175ml', '5 oz'],
          ['250ml', '8 oz'],
        ] as const) {
          const rows = await tx
            .update(modifierOptions)
            .set({ name: to })
            .where(and(eq(modifierOptions.groupId, glass.id), eq(modifierOptions.name, from)))
            .returning({ id: modifierOptions.id });
          changed += rows.length;
        }
      }
      // Keep the demo tax rate in step if it is still the single demo category.
      const rates = await tx
        .select()
        .from(taxCategories)
        .where(
          and(
            eq(taxCategories.businessId, businessId),
            inArray(taxCategories.name, ['Sales tax', 'Standard 20%']),
          ),
        );
      for (const r of rates) {
        if (r.name !== 'Sales tax' || r.ratePpm !== SALES_TAX_PPM) {
          await tx
            .update(taxCategories)
            .set({ name: 'Sales tax', ratePpm: SALES_TAX_PPM })
            .where(eq(taxCategories.id, r.id));
          changed += 1;
        }
      }
      return changed > 0 ? 'updated' : 'unchanged';
    }

    const accountRows = await tx.select().from(accounts).where(eq(accounts.businessId, businessId));
    const accountByCode = new Map(accountRows.map((a) => [a.code, a.id]));

    const [salesTax] = await tx
      .insert(taxCategories)
      .values({ orgId, businessId, name: 'Sales tax', ratePpm: SALES_TAX_PPM })
      .returning();
    await tx
      .update(businesses)
      .set({ defaultTaxCategoryId: salesTax!.id })
      .where(and(eq(businesses.id, businessId), isNull(businesses.defaultTaxCategoryId)));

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
        g.options.map((o, sortOrder) => ({
          orgId,
          groupId: row!.id,
          name: o.name,
          priceDeltaMinor: o.delta,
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
            taxCategoryId: salesTax!.id,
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
    return 'created';
  });
}
