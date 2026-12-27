# Phase 8 progress

One short report per slice of `docs/phase-8-plan.md`. If work stops, continue from the first slice that is not marked done.

| Slice | What                          | State            |
| ----- | ----------------------------- | ---------------- |
| 1     | Accounting fixes              | Done (`f3f0487`) |
| 2     | Stock categories              | Done (`b3b79cf`) |
| 3     | Storage places inside a venue | Done (`2c0e7a6`) |
| 4     | Inventory dashboard           | Done (`291c6c4`) |
| 5     | Daily inventory closing       | Done (`8724104`) |
| 6     | Stock accounting method       | Done (`0f4af97`) |
| 7     | Ordering from the table       | Done             |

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

## Slice 4: inventory dashboard

**What works.** One page for one venue: stock value, low items, what is owed to suppliers, open orders with the late ones, value by
category and by place, what needs attention, and when stock was last compared with the books. Every card leads to its page.

**Where.** Inventory > Dashboard (`/inventory/dashboard`), first in the menu.

**Permission.** `inventory:dashboard` (owners and managers have it).

**Migration.** `0142_inventory_dashboard_permission`: only the permission.

**Tests.** API 679 of 679, unit tests, lint and types all pass; browser 74 of 74 (one storefront test, not part of this slice, needed its automatic
retry: it can read a menu copy up to 10 seconds old). The migration was rehearsed on a local copy of the live backup: only `roles` changed.

**Decisions**

- It adds nothing up itself: it uses the functions behind the other pages, and a test compares every figure with them.
- "Low" is per venue, so moving stock between places never makes an item low.
- "We owe suppliers" is this venue's bills. The whole business and account 2300 stay on Suppliers.

## Slice 5: daily closing

**What works.** Each place of a venue is counted at the end of a trading day: started, counted blind, submitted, checked, posted. One
closing per place and day, booked once, dated its day, also when it is posted late. Any count that is not posted can be cancelled.

**Where.** Inventory > Daily closing (`/inventory/closing`). The count itself is the count page.

**Permission.** `inventory:closing` (owners and managers have it; needs `inventory:count`).

**Migrations.** `0143_daily_closing` (columns and indexes on `stock_counts`), `0144_daily_closing_rules` (cancelled counts never change; the
permission). No existing count, stock or entry changes.

**Tests.** Lint and typecheck 30/30, unit 14/14 tasks, API 690/690, browser 75/75 on a fresh database. The migrations were rehearsed on the local copy of the
backup: 108 tables, only `roles` changed (the new permission), the same quantities, values and journal totals.

**Decisions**

- Counted every day: kitchens, places a station takes from, and the one sales without a station take from. A store is optional.
- A closing is compared with what the place held when it was submitted, or at the end of its day when that is over. A sale that arrives
  between counting and posting is therefore not a loss.
- A day can be closed up to 31 days late, but not once the place was counted later: that count already booked the difference.
- When the venue's Relay is away or still has sales to send, posting needs a second yes, and the closing keeps that it was so.
- New: **Cancel this count**, for every regular count that is not posted. Without it, a count started by mistake would block the closing.
- "Since the last count" on the inventory report leaves closings out.
- Running deductions again after a closing still moves the cost from waste to cost of sales, as it did after any count; the next count
  settles the quantity.

## Slice 6: inventory accounting method

**What works.** Each business has one method for all its venues: **Recipe** (as before), **Simple** (a move from a store to a kitchen is the
cost) or **Audit** (a full count is the cost). Every business is on Recipe until its owner changes it, from the first day of a coming month.
The change waits until every place is closed for the last day, every Relay has sent its sales and the month is open; then it happens by itself,
with one entry for what is in the kitchens, so nothing is booked twice.

**Where.** Settings > Inventory method (`/settings/inventory-method`). Notes on Finance > Profit & loss (Audit: when food cost was last
booked) and on Reports > Inventory, Usage and Theoretical vs actual.

**Permission.** `inventory:method` (owners only).

**Migrations.** `0145_inventory_method` (two tables, `businesses.inventory_method`, `valued_milli` on stock levels and movements, empty for every
row there is), `0146_inventory_method_rules` (row security, history that cannot change, the permission). No existing stock or entry changes.

**Tests.** 713 API tests (23 of them new, in `inventory-method.test.ts`), all unit tests, 76 browser tests on a fresh database, types and lint: all pass.

**Decisions**

- Waste from a kitchen in Simple moves its cost from food cost to waste (Dr 5100, Cr 5000): it was booked when it went to the kitchen.
- In Simple a sale from a store place still books its cost, because it left the store without a move.
- In Audit, food given free is part of food cost (5000), not of 5110: nobody books it per sale.
- What was sold in the new month before the last closing is posted is put right by the same entry, as if the change was at midnight.
- A sale of the old month that arrives after the change takes no stock: the full count has it. It is listed under Needs attention.
- After 7 days without all closings the change is given up, the old method goes on, and the page says so.
- Deductions cannot be run again, and days cannot be closed, before the last change.
- Simple needs deliveries to arrive in a store and sales to take from kitchens; a place that holds stock then keeps its kind.

## Slice 7: orders from the table by QR

**What works.** A guest scans the code on their table, chooses from the menu and sends it to the waiter. The till rings and shows it on every
screen. Accept puts the items on the table's bill (or opens one) and sends them to the kitchen; reject tells the guest why. Unanswered requests end
after 10 minutes and the guest is told to call a waiter. Nothing is on a bill, in the kitchen, in stock or in the books before a waiter accepts. It works
the same at a venue with a Relay.

**Off by default.** Each venue has two switches, Pickup orders and Table orders. Both are off for every venue, also those with a page today, until
somebody turns them on. No Turnstile keys were set, so in production neither can take an order yet.

**Where.** HQ › Locations › Storefront ("What guests can order"); HQ › QR codes (print, renew one or all); the till › Table orders; HQ › Reports ›
Operations › Table orders (who answered, the result, the time to accept; export, print, e-mail).

**Permissions.** `tables:answer` (owners, managers, staff), `reports:table_orders` (owners, managers). Switches and codes: `storefront:manage`.

**Migrations.** `0147_table_orders` (two switches and a pause on `storefronts`, all off; `storefront_changes`, `table_codes`,
`table_requests`), `0148_table_orders_rules` (row security, rows that cannot change, the permissions). On the Relay: SQLite `0012_table_requests`. No existing bill,
stock or entry changes.

**Relay.** 0.1.9 is prepared, not released. A venue with an older one cannot turn table orders on.

**Tests.** API 738/738 (25 of them new: orders from the table, four of those with a real Relay and the line cut), all unit tests, types and lint, 77 browser tests
on fresh databases. The migrations were rehearsed on the local copy of the backup: only `roles` changed, the same quantities, values and journal totals.

**Decisions**

- Pickup orders got a switch too, off for everyone: the Turnstile keys that table orders need would have opened pickup by themselves.
- The code is in the address and hidden in the logs. A photo of it works from home until it is renewed; the waiter's answer is the real protection.
- Limits: one waiting request per table, 12 an hour per table, 60 in 10 minutes per address, 30 lines, 20 of each.
- The storefront's opening hours apply to the tables too.
- Accepting opens a bill for 1 guest unless the waiter changes it, and never sends what the waiter typed and did not send yet.
- The bill gets the prices the guest saw, also when the menu changed in between.
- Alcohol shows "Check age" to the waiter.
- A phone shows its own requests for 12 hours, never the table's bill.
- Requests are answered on the till only, not in HQ. Table orders count as sales in the venue, not online.
- Roles made by the owner do not get the two permissions by themselves, except one that hires staff and uses the tablets: it gets `tables:answer`.
  Nobody may give a role that can do more than their own, so without it that person could not hire waiters any more. For the same reason a
  copy of the Manager role needs the new permissions of slices 2 to 7 ticked before it can give Manager again.
- Turning orders off works without the plan; turning them on needs it.
