import { schema } from '@tably/db/pg';
import type { StockBaseUnit, StockCategory } from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';

const { stockItems, stockItemUnits, suppliers, supplierItems } = schema;

interface DemoItem {
  name: string;
  category: StockCategory;
  baseUnit: StockBaseUnit;
  /** Reorder level, whole base units. */
  par?: number;
  prepared?: boolean;
  /** Purchase units: name, base units in one (whole), the supplier and its price in cents; first is the default. */
  units?: { name: string; size: number; supplier: string; priceMinor: number; sku?: string }[];
}

const SUPPLIERS: {
  name: string;
  terms: number;
  contact?: string;
  email?: string;
  expenseOnly?: boolean;
}[] = [
  { name: 'Greco Foods', terms: 14, email: 'orders@grecofoods.example' },
  { name: 'Metro Dairy', terms: 7, contact: 'Sam' },
  { name: 'Molino Rossi', terms: 30 },
  { name: 'Salumeria Bruni', terms: 14 },
  { name: 'Metro Beverage', terms: 14 },
  { name: 'Pack & Co', terms: 30 },
  { name: 'City Cleaning Supply', terms: 30, expenseOnly: true },
];

const ITEMS: DemoItem[] = [
  {
    name: 'Mozzarella fior di latte',
    category: 'food',
    baseUnit: 'g',
    par: 5000,
    units: [{ name: 'Bag 1 kg', size: 1000, supplier: 'Metro Dairy', priceMinor: 980 }],
  },
  {
    name: 'San Marzano tomatoes',
    category: 'food',
    baseUnit: 'g',
    par: 10000,
    units: [{ name: 'Tin 2.5 kg', size: 2500, supplier: 'Greco Foods', priceMinor: 415 }],
  },
  {
    name: 'Extra virgin olive oil',
    category: 'food',
    baseUnit: 'ml',
    par: 5000,
    units: [{ name: 'Can 5 L', size: 5000, supplier: 'Greco Foods', priceMinor: 5900 }],
  },
  {
    name: 'Parmigiano Reggiano',
    category: 'food',
    baseUnit: 'g',
    par: 2000,
    units: [{ name: 'Wedge ~1 kg', size: 1000, supplier: 'Greco Foods', priceMinor: 2450 }],
  },
  {
    name: 'Fresh basil',
    category: 'food',
    baseUnit: 'g',
    par: 300,
    units: [{ name: 'Bunch 100 g', size: 100, supplier: 'Greco Foods', priceMinor: 220 }],
  },
  {
    name: 'Flour 00',
    category: 'food',
    baseUnit: 'g',
    par: 25000,
    units: [{ name: 'Bag 25 kg', size: 25000, supplier: 'Molino Rossi', priceMinor: 3800 }],
  },
  {
    name: 'Guanciale',
    category: 'food',
    baseUnit: 'g',
    par: 1000,
    units: [{ name: 'Piece ~1.5 kg', size: 1500, supplier: 'Salumeria Bruni', priceMinor: 2760 }],
  },
  {
    name: 'Ricotta',
    category: 'food',
    baseUnit: 'g',
    par: 2000,
    units: [{ name: 'Tub 1.5 kg', size: 1500, supplier: 'Metro Dairy', priceMinor: 930 }],
  },
  {
    name: 'Frozen calamari',
    category: 'food',
    baseUnit: 'g',
    par: 3000,
    units: [{ name: 'Box 2 kg', size: 2000, supplier: 'Greco Foods', priceMinor: 2400 }],
  },
  { name: 'Pizza dough ball', category: 'food', baseUnit: 'each', par: 40, prepared: true },
  {
    name: 'Espresso beans',
    category: 'beverage',
    baseUnit: 'g',
    par: 4000,
    units: [{ name: 'Bag 1 kg', size: 1000, supplier: 'Metro Beverage', priceMinor: 1900 }],
  },
  {
    name: 'House red (Montepulciano)',
    category: 'beverage',
    baseUnit: 'each',
    par: 12,
    units: [{ name: 'Case of 6', size: 6, supplier: 'Metro Beverage', priceMinor: 5400 }],
  },
  {
    name: 'San Pellegrino 750 ml',
    category: 'beverage',
    baseUnit: 'each',
    par: 24,
    units: [{ name: 'Case of 12', size: 12, supplier: 'Metro Beverage', priceMinor: 1740 }],
  },
  {
    name: 'Oat milk',
    category: 'beverage',
    baseUnit: 'ml',
    par: 6000,
    units: [{ name: 'Carton 1 L', size: 1000, supplier: 'Metro Beverage', priceMinor: 310 }],
  },
  {
    name: 'Takeaway box 12 in',
    category: 'packaging',
    baseUnit: 'each',
    par: 100,
    units: [{ name: 'Sleeve of 50', size: 50, supplier: 'Pack & Co', priceMinor: 1550 }],
  },
  {
    name: 'Paper bag, large',
    category: 'packaging',
    baseUnit: 'each',
    par: 100,
    units: [{ name: 'Pack of 100', size: 100, supplier: 'Pack & Co', priceMinor: 1900 }],
  },
];

/**
 * A small stock catalogue and supplier list for the demo menu (docs/phase-4-plan.md, slice 1). Only runs for a
 * business that has no stock items and no suppliers yet, so nothing edited in HQ is overwritten. Idempotent.
 * Runs as the schema owner (bypasses RLS). Returns whether it created anything.
 */
export async function seedDemoStock(db: Db, orgId: string, businessId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const has = await tx
      .select({ id: stockItems.id })
      .from(stockItems)
      .where(eq(stockItems.businessId, businessId))
      .limit(1);
    const haveSuppliers = await tx
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(eq(suppliers.businessId, businessId))
      .limit(1);
    if (has.length > 0 || haveSuppliers.length > 0) return false;

    const supplierRows = await tx
      .insert(suppliers)
      .values(
        SUPPLIERS.map((s) => ({
          orgId,
          businessId,
          name: s.name,
          paymentTermsDays: s.terms,
          contactName: s.contact ?? null,
          email: s.email ?? null,
          expenseOnly: s.expenseOnly ?? false,
        })),
      )
      .returning();
    const supplierId = (name: string) => supplierRows.find((s) => s.name === name)!.id;

    for (const item of ITEMS) {
      const [row] = await tx
        .insert(stockItems)
        .values({
          orgId,
          businessId,
          name: item.name,
          category: item.category,
          baseUnit: item.baseUnit,
          parMilli: item.par === undefined ? null : item.par * 1000,
          isPrepared: item.prepared ?? false,
        })
        .returning();
      for (const [i, u] of (item.units ?? []).entries()) {
        const [unit] = await tx
          .insert(stockItemUnits)
          .values({
            orgId,
            businessId,
            stockItemId: row!.id,
            name: u.name,
            factorMilli: u.size * 1000,
            isDefault: i === 0,
          })
          .returning();
        await tx.insert(supplierItems).values({
          orgId,
          businessId,
          supplierId: supplierId(u.supplier),
          stockItemId: row!.id,
          unitId: unit!.id,
          supplierSku: u.sku ?? null,
          lastPriceMinor: u.priceMinor,
        });
      }
    }
    return true;
  });
}
