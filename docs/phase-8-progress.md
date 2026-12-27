# Phase 8 progress

One short report per slice of `docs/phase-8-plan.md`. If work stops, continue from the first slice that is not marked done.

| Slice | What                               | State            |
| ----- | ---------------------------------- | ---------------- |
| 1     | Accounting fixes                   | Done (`f3f0487`) |
| 2     | Stock categories                   | Done             |
| 3     | Storage places inside a venue      | Next             |
| 4     | Inventory dashboard                | To do            |
| 5     | Daily inventory closing            | To do            |
| 6     | Stock accounting method            | To do            |
| 7     | Ordering and paying from the table | To do            |

## Slice 2: stock categories

**What works.** The business makes its own categories for stock items: add, rename, move items to another, archive. Each shows
how many items it holds, their value and its share. Two become one by moving everything out of one and archiving it. Who did what
is kept in a history. Categories move no money and no stock; the type (food, beverage, packaging) still decides the accounts.

**Where.** Inventory > Categories (`/inventory/categories`); a category filter and column on Inventory > Stock items; the category on
the item form and page; Reports > Inventory > Stock value, "By category" and "By item", on screen, in Excel, PDF and print.

**Permission.** `inventory:categories`, for the whole business (owners and managers have it).

**Migrations.** `0138_stock_categories`, `0139_stock_categories_rules`. The names typed as free text before become categories (the
same name in another case becomes one) and the items keep theirs.

**Tests.** API 664 of 664, every other package green, browser tests 73 of 73.

**Decisions**

- The old text column `own_category` stays, unread and unwritten, and goes in a later release, so the HQ published before keeps working.
- The page needs `inventory:categories`; anyone who sees stock can read the names.
- Moving and archiving move the items in use. Archived items keep their category and value; one cannot come back into an
  archived category.
- A new name typed on the item form needs `inventory:categories` too.
- The stock value CSV keeps its columns; Excel and PDF have the new tables.
- "Items" in the report counts items with stock or movements at the location, so it can be lower than on the Categories page.
- Archived empty categories are behind "Show archived".
