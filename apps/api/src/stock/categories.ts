import { schema } from '@tably/db/pg';
import { stockCategoryInputSchema, type StockCategoryChangeKind } from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { AccessClaims } from '../auth/claims';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { AppError, forbidden } from '../errors';

const { memberships, stockCategories, stockCategoryChanges, users } = schema;
type Category = typeof stockCategories.$inferSelect;

/** The name of the person signed in, for a record that keeps it. */
export async function nameOf(tx: Tx, c: AccessClaims): Promise<string> {
  const [who] = await tx
    .select({ name: users.displayName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.id, c.mid));
  return who?.name ?? 'Staff';
}

export async function recordCategoryChange(
  tx: Tx,
  c: AccessClaims,
  category: Category,
  change: {
    kind: StockCategoryChangeKind;
    before?: string | null;
    after?: string | null;
    toCategoryId?: string | null;
    items?: number;
  },
): Promise<void> {
  await tx.insert(stockCategoryChanges).values({
    orgId: category.orgId,
    businessId: category.businessId,
    categoryId: category.id,
    ...change,
    byName: await nameOf(tx, c),
    byMembershipId: c.mid,
  });
}

/** Adds one, once per name whatever its case: two people adding "Meats" at once make one category. */
export async function addCategory(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  name: string,
): Promise<{ category: Category; isNew: boolean }> {
  const [added] = await tx
    .insert(stockCategories)
    .values({ orgId: c.org, businessId, name })
    .onConflictDoNothing()
    .returning();
  if (added) {
    await recordCategoryChange(tx, c, added, { kind: 'added', after: added.name });
    return { category: added, isNew: true };
  }
  const [there] = await tx
    .select()
    .from(stockCategories)
    .where(
      and(
        eq(stockCategories.businessId, businessId),
        sql`lower(${stockCategories.name}) = lower(${name})`,
      ),
    );
  return { category: there!, isNew: false };
}

export const archivedCategory = (name: string) =>
  conflict(`The category ${name} is archived: restore it or choose another`, 'CATEGORY_ARCHIVED');

/**
 * The category an item form names: by id, or by a name that joins the category called that or adds it (what the form
 * before phase 8 sent, and "New category" on today's). `undefined` = the form says nothing. The category is held until the
 * item is saved, so it cannot be archived in between.
 */
export async function chosenCategory(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  b: { categoryId?: string | null | undefined; ownCategory?: string | null | undefined },
): Promise<string | null | undefined> {
  if (b.categoryId === undefined && b.ownCategory === undefined) return undefined;
  if (b.categoryId) {
    const [row] = await tx
      .select()
      .from(stockCategories)
      .where(and(eq(stockCategories.id, b.categoryId), eq(stockCategories.businessId, businessId)))
      .for('share');
    if (!row) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown category for this business');
    if (!row.isActive) throw archivedCategory(row.name);
    return row.id;
  }
  if (!b.ownCategory) return null;
  const { name } = stockCategoryInputSchema.parse({ name: b.ownCategory });
  const [same] = await tx
    .select()
    .from(stockCategories)
    .where(
      and(
        eq(stockCategories.businessId, businessId),
        sql`lower(${stockCategories.name}) = lower(${name})`,
      ),
    )
    .for('share');
  if (same && !same.isActive) throw archivedCategory(same.name);
  if (same) return same.id;
  if (!c.perms.includes('inventory:categories'))
    throw forbidden('A new category needs inventory:categories', 'MISSING_PERMISSION');
  return (await addCategory(tx, c, businessId, name)).category.id;
}
