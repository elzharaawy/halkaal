# Phase 8 progress

One short report per slice of `docs/phase-8-plan.md`. If work stops, continue from the first slice that is not marked done.

| Slice | What                               | State            |
| ----- | ---------------------------------- | ---------------- |
| 1     | Accounting fixes                   | Done (`f3f0487`) |
| 2     | Stock categories                   | Done (`b3b79cf`) |
| 3     | Storage places inside a venue      | Done             |
| 4     | Inventory dashboard                | Next             |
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

## Slice 3: storage places inside a venue

**What works.** A venue has places: "Main store" for everybody, plus the kitchens and bars it adds. Each place has its own
quantities. Several items can be moved at once, with a note; a move posts nothing. A sale takes its ingredients from the place of its
kitchen station. Deliveries, waste, transfers, goods sent back and counts say which place. A venue with one place looks as before.

**Where.** Inventory > Places (`/inventory/places`); "Where it is" and Move stock on a stock item's page; a Place field on
receiving, waste, transfers, credit notes and Start count.

**Permission.** `inventory:places` to change places (owners and managers; their own venue is enough); moving stock is
`inventory:receive`.

**Migrations.** `0140_storage_places`, `0141_storage_places_rules`. Every venue gets "Main store" with today's stock. Rehearsed with 0138
and 0139 on a local copy of the live backup of December 27: of 108 tables only `roles` changed (the new permissions); journal
totals, quantities and values are the same. That backup holds no stock yet, so a test also runs the migration over stock,
sales and moves and compares each item.

**Tests.** API 677 of 677, every other package green, browser tests 74 of 74 (in three parts at once, `pnpm test:e2e:fresh --parts=3`).

**Decisions**

- One average cost per venue; a place's value is its quantity at that cost.
- Two marks, one place each: where deliveries arrive, and where sales without a station take from. Both start on "Main store".
- The first count is of the whole venue and goes to the place where deliveries arrive. Later counts are of one place, one open per place.
- What comes back after a refund or a re-run goes to the place it was taken from.
- A transfer to another venue arrives where that venue's deliveries arrive.
- At most 20 places; one is archived only when it is empty, unmarked, without a station and without an open count.

**Fault found and fixed (it was there before).** Re-running the deductions of a sale whose ingredients had already been returned
after a refund gave the stock back a second time. A re-run now gives back only what is still out.
