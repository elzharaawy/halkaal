# Phase 8 plan: supplier bills in lines, stock by category and place, and orders from the table

Status: **approved 2026-12-27**. Slices 1 (§4) and 2 (§5) are built, not published. Slices 3 to 7
are written out just before each is built (2026-12-28: the owner approved building 2 to 7 in one go, without a yes in between).
Progress and results: `docs/phase-8-progress.md`.

It answers the owner's report "System improvements and missing things" (2026-12-26), read in full on 2026-12-27 (§13). The
report itself stays out of the repository, which is public. Same shape as the other phase plans. Terms and
conventions come from `CLAUDE.md` (integer cents, UUIDv7, `withTenant` + RLS, posted entries never change, US dollars,
tax on top).

## 1. Goal

- Every report prints, a supplier bill says what was bought, and the accounts behind debts are named (slice 1).
- Stock is grouped by the business's own categories (2), kept per place inside a venue (3), seen on one page (4) and
  closed every day by the people who use it (5).
- A business chooses how food cost gets into its books (6).
- A guest orders from the table with a phone, and a waiter decides (7).

## 2. Already built: where it is, and whether it passes

Checked by reading the code and its tests. The database tests were not run again for this plan.

| What                    | Where                                             | The test                                    | Result                                         |
| ----------------------- | ------------------------------------------------- | ------------------------------------------- | ---------------------------------------------- |
| Item availability       | HQ `/menu/availability`; also the kitchen display | A sold-out item leaves the tills and online | Passes, with the delays below. **Small fix**   |
| Kitchen display         | `/kds/`, a button per kitchen along the top       | An order shows only in the right kitchen    | Passes only once chosen. **Small fix**         |
| Supplier bills          | HQ `/purchasing/bills`, paid in full or in part   | A bill raises the debt, a payment lowers it | Passes. **Small fix** for a payment sent twice |
| Ledger, running balance | `/finance/accounts` > an account > General ledger | Totals cover every entry, match the balance | Passes                                         |

**Ledger.** Totals and balance are added up in the database over every line, also when the page lists only the newest 1,000.

### How long a sold-out item stays

| Where                                 | Longest wait | Why                                                                                        |
| ------------------------------------- | ------------ | ------------------------------------------------------------------------------------------ |
| Till, venue without a Relay           | 15 s         | An open order reads the menu every 15 s. The server refuses the item at once               |
| Till, venue with a Relay              | about 30 s   | The Relay asks the cloud every 15 s, then the till asks the Relay. Longer without internet |
| Till, sold out on the kitchen display | 15 s         | It goes straight to the cloud or the Relay the till uses                                   |
| Online menu, opened or reloaded       | 60 s         | The guest's browser may keep the page for 60 s. A new guest sees the change at once        |
| Online menu, page left open           | no limit     | An open page never reads the menu again                                                    |

At a Relay venue, add up to 15 s online for an item sold out on the kitchen display. A guest can never **order** a sold-out
item: the price check and the checkout both refuse it. "Within seconds" is true for refusing, not for showing.

### Small fixes, done with slice 1

1. **Kitchen display forgets its kitchen.** It opens on "All" and goes back to "All" after a reload or restart. Fix: the
   screen remembers its kitchen. Items without a kitchen show only under "All" and "No station"; a screen set to one
   kitchen will show a notice when such tickets wait.
2. **Online menu.** The page reads the menu again every 30 s while it is in view and when the guest comes back to it, and
   the browser keeps it for 15 s instead of 60. The longest wait becomes about 40 s. Guests with the page open share one
   read of the API per storefront for 10 s, so many open pages do not use up the API's limit of reads.
3. **A bill, a payment or a credit note sent twice counts twice.** They carry no id of their own (expenses do). Fix: §4.2.
   The same goes for **receiving goods**: a part delivery sent twice added its stock and its bill twice (added 2026-12-27).
4. **"Overdue" on suppliers uses the UTC day**, so in a US evening a bill due today already shows as overdue. Fix: the
   location's day, as on the bills page.

None of the four needs a migration.

## 3. Decisions for the whole phase

1. **The owner's decisions stand**: accounts 2300 and 1050 only; the owner alone changes the accounting method, from the
   first day of a future month; every venue starts with one place, "Main store"; table orders need internet. None is a bad
   idea in the code. Three need a condition: 2300 (§4.4), the accounting method (§9) and the table orders' switch (§10).
2. **Each new page has its own permission**, as asked. By default it goes to the roles that do that work today:

   | Slice | Permission             | Page or action                  | By default                                        |
   | ----- | ---------------------- | ------------------------------- | ------------------------------------------------- |
   | 2     | `inventory:categories` | Categories                      | Owner, Manager, own roles with `inventory:manage` |
   | 3     | `inventory:places`     | Storage places                  | the same                                          |
   | 4     | `inventory:dashboard`  | Inventory dashboard             | roles with `inventory:view`                       |
   | 5     | `inventory:closing`    | Review and post a daily closing | roles with `inventory:manage`                     |
   | 6     | `inventory:method`     | Change the accounting method    | Owner only; cannot be given to another role       |
   | 7     | `tables:answer`        | Answer table orders             | roles with `pos:use`                              |
   | 7     | `reports:table_orders` | The table orders report         | roles with `reports:read`                         |

   **A migration gives them out**, not only the seed: a live database is not seeded again. A Relay already accepts
   permissions it does not know.

3. **Who and when.** Each new record keeps the person's name, their membership id and the time. Records are insert-only, or
   have a history table beside them.
4. **Sent twice, booked once.** Every form that moves money or stock makes its own id. The same id with the same content
   answers the first result; with other content it is 409.
5. **Plan feature.** Slices 1 to 6 belong to `inventory`, slice 7 to `storefront`. New routes are marked and join
   `plan-guard.test.ts` and `scope-sweep.test.ts`.
6. **Mockups first**, in `docs/design/11 phase 8/` with the generator the other folders use, entered in
   `docs/design-map.md`, and shown to the owner before a screen is built.

## 4. Slice 1: quick wins

### 4.1 Print

**Goal.** Every report prints complete: all rows, the business's name, the days, page numbers.

- The PDF export already has all four, with totals and the table head on every page. **Print is that PDF, opened in a new
  tab** (the page's `/export` route with `format=pdf&print=1`, sent `inline`), where the browser's own Print is used. No
  second layout, so print and export cannot differ.
- The button stands beside Export on **every page that has Export**: all reports on the hub, and Expenses, Journal,
  General ledger, Trial balance, Profit & loss, Balance sheet, Sales tax, Month end, Customers, Segments, Guest credit.
- Pages with no PDF today keep what they have: Dashboard, Chart of accounts, Bank, Tips, Timesheets, Payroll.
- **All rows or nothing.** Measured on this computer: 1,000 ledger lines take 3 s, 5,000 take 12 s, 15,000 take 35 s
  (1.2 MB). Hosts stop slow requests, so Print refuses more than 10,000 rows with "choose fewer days, or export to Excel"
  and never leaves rows out silently. The limit is checked on the live host before release.
- Known limit: the PDF's font has no Arabic, Chinese or emoji; they print as empty boxes.

### 4.2 Supplier bills in lines

**Goal.** A bill shows what was bought, on which account, and its lines add up to its total. Old bills open as before.

**Decisions**

1. **Two kinds of bill stay.** A bill for **goods** is made by receiving a purchase order. Its lines already exist
   (`goods_receipt_lines`): they are **shown**, not stored again. A bill **typed by hand** gets new, stored lines.
2. **Typed lines go to expense accounts only**: the list staff may use for cash from the drawer (6300, 6500 to 6550 and
   the business's own). Stock is still bought through a purchase order; a stock account typed on a bill would raise the
   books without raising the stock, and the hourly check would fail (question 3).
3. **How a line is worked out**, in whole cents, rounding half-even:
   `gross = quantity × unit price`, `net = gross − discount`, `tax = net × tax %`, `total = net + tax`.
   Quantity takes three decimals. The discount is typed as % or $ and is never more than the gross. Tax is part of the
   cost, as decided in phase 4: it goes to the line's account, and there is no input tax account.
4. **The supplier's rounding.** Some suppliers work tax out on the whole invoice, a cent or two away from ours. A line's tax
   may be typed over, by at most 5 cents. The form also takes the invoice's own total and shows the difference; the bill
   saves only when it is zero.
5. **A posted bill never changes.** A mistake is corrected with a credit note, as today. A credit note on a typed bill names
   the **line** it is for, at most what is left of that line. Today it goes to the bill's first account, which would be
   wrong once a bill has several.
6. **Old typed bills** open as one line: their description, account and total, quantity 1, no tax or discount shown.
   Nothing is written into old records.

**Data model** (tenant tables; RLS, `TENANT_TABLES`, composite foreign keys)

| Table                                    | Change                                                                                                                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `supplier_bill_lines` (new, insert-only) | `bill_id`, `line_no`, `description`, `account_id`, `qty_milli`, `unit_price_minor`, `discount_ppm` (null = typed in $), `discount_minor`, `tax_rate_ppm`, `tax_minor`, `total_minor` |
| `supplier_bills`                         | `line_count` (0 = an old or goods bill), `created_by_membership_id`                                                                                                                  |
| `supplier_payments`, `supplier_credits`  | `by_membership_id`; credits also `bill_line_id`                                                                                                                                      |

- A deferred trigger checks at commit that a bill has `line_count` lines and that they add up to `total_minor`.
- At most 100 lines. The bill, payment and credit note ids come from the form (§3.4): 409 `BILL_EXISTS` / `PAYMENT_EXISTS`
  / `CREDIT_EXISTS` when the content differs. Built first, without a migration: what was sent is compared with the record itself.
- The API is published before HQ, so for one release it also takes the old one-line request.

**Journal entries.** The sources stay the same (`supplier_bill`, `supplier_credit`): one entry per bill, one debit per
account, one credit to 2300. For example:

| Line                                               | Gross   | Discount | Tax 8.875% | Total       | Account |
| -------------------------------------------------- | ------- | -------- | ---------- | ----------- | ------- |
| 4 boxes of gloves at $12.50, 10% off               | $50.00  | $5.00    | $3.99      | $48.99      | 6300    |
| Fridge repair, 1 at $120.00, no tax                | $120.00 | –        | –          | $120.00     | 6520    |
| **Bill**: Dr 6300 $48.99, Dr 6520 $120.00, Cr 2300 | $170.00 | $5.00    | $3.99      | **$168.99** |         |

A payment stays Dr 2300, Cr 1100 or 1000. A credit note on the first line is Dr 2300, Cr 6300. A bill dated in a locked
month is refused (409 `PERIOD_LOCKED`): a person dated it, so it does not join `POSTS_LATE`.

### 4.3 The accounts behind debts

- **Suppliers**: each supplier shows "Owed on 2300 Accounts payable" with the amount. **Customers** and **Guest credit**
  show "Owes on 1050 Owed by guests".
- The name comes from the business's own chart. It links to the ledger only for people with `finance:view`; others see the
  text. Nobody chooses another account in this phase.

### 4.4 Suppliers against account 2300

- 1050 is closed to manual entries and compared with the customers every hour. **2300 is neither**: a bookkeeper may type
  on it, for example an old debt. The suppliers' total can then differ from the account and nothing says so.
- For people with `finance:view` and all locations, Suppliers shows three figures: owed on bills, balance of 2300, and
  typed by hand. Bills plus typed by hand must equal the account. The hourly check gets this comparison
  (`supplier_debt_vs_ledger`). Manual entries on 2300 stay allowed (question 2).

### 4.5 Permissions, Relay, screens, tests

**Permissions.** No new page, so nothing new. Bills: `inventory:view` to see, `inventory:manage` to enter, pay and credit,
as today. A new read, `GET /locations/:id/bill-accounts` (`inventory:manage`), gives codes and names without balances,
because a manager cannot open the chart of accounts. Print follows the page's own rights.

**Relay and offline.** Bills are cloud data and need internet, as today. Paying from the drawer at a Relay venue stays
refused (`RELAY_OWNED`).

**Screens** (mockups first): `bill-new` (`/purchasing/bills/new`: lines, totals, difference from the invoice),
`bill-detail` (`/purchasing/bills/:id`: lines, payments, credit notes, entry, for old and goods bills too),
`supplier-account`, `customer-account`, `report-print`.

**Tests, written first**

- Ledger and domain: for random lines, the lines add up to the bill and the entry balances; a full discount, zero tax,
  half-cent rounding, tax typed over by 5 and by 6 cents.
- API: the example above to the cent; lines that do not add up are refused by the database too; the same bill, payment and
  credit note sent twice, also at the same moment, post once; the same id with other content is 409; a line on an
  inventory, system, archived or another business's account is refused; a credit note goes to its own line's account; a
  locked month.
- Old bills: one made before the migration opens, is paid in part, and is credited, with the same balance as before.
- `money-agrees.test.ts` gets random bills, payments and credit notes, and compares suppliers with 2300.
- Print: every page with Export has Print; the PDF of a ledger over many pages holds the first and last row, the business,
  the days and "Page 1 of N"; past the limit it is refused.
- Kitchen display: the chosen kitchen is there after a reload. Storefront: an open page drops an item sold out meanwhile.

**Not included.** Editing or deleting a posted bill; a draft bill; a photo of the invoice; stock items on a typed bill;
unit prices in parts of a cent; choosing another payable or receivable account; bills by age (phase 9).

**Size: medium.**

## 5. Slice 2: inventory categories

**Goal.** A page to add, rename and archive the business's own stock categories, one per stock item. Done when the
categories' values add up to the total stock value.

**Decisions**

1. **Type and category stay two things.** Type (food, beverage, packaging) decides the accounts and does not change here.
   A category only groups.
2. **An item has one category or none.** Items without one show as "No category", with their value, so the sum is always
   complete (question 4).
3. **Rename changes one row** and every item follows, in old reports too: a report shows today's name for a past day.
4. **A category with active items cannot be archived** (409 `CATEGORY_IN_USE`). The same dialog offers to move the items to
   another category first, which is also how two categories are merged. A category that still holds value through archived
   items stays in the list, marked, so no value disappears.
5. Names are unique in a business whatever the case ("meats" is "Meats"), at most 40 characters. There is no delete.

**Data model**

| Table                                       | What                                                                                                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stock_categories` (new)                    | `business_id`, `name` (unique in lower case), `is_active`, times                                                                                                                |
| `stock_category_changes` (new, insert-only) | which category, `added` / `renamed` / `archived` / `restored` / `items_moved`, before and after, how many items, who, when. (`audit_log` needs a location; a category has none) |
| `stock_items`                               | `category_id`, null = none; its foreign key includes the business, so a category of another business is impossible                                                              |

**Moving today's texts.** The migration makes one category per different `own_category` text (spaces trimmed, case ignored,
the spelling most items use) and points the items to it. It then checks that every item with a text has a category, and
fails as a whole if not. It touches no quantity, value or entry. The old column stays, unread, so that the
API can be rolled back, and goes in a later release (not in slice 3: the slices may be published together). A second run finds nothing to do.

**Journal entries.** None. A category moves no money, and a test checks that no entry or movement is written.

**API and permissions.** `GET /businesses/:id/stock-categories?locationId=` (`inventory:view`: names, items, value; a
manager of one venue gets that venue's values only). `POST` on the same address, `PATCH /stock-categories/:id` and
`POST /stock-categories/:id/move-items` need `inventory:categories` for the whole business. Choosing an item's category
stays `inventory:manage`. The item form picks from the list instead of taking free text, and offers "New category" to
people who may add one. For one release the API still takes the old text.

**Relay and offline.** Nothing: the Relay holds no stock.

**Screens** (mockups first): `stock-categories` (`/inventory/categories`: name, items, value, share, "No category", total;
add, rename, move items, archive, history), a category filter on `/inventory`, and values by category on the Stock value
report, in Export and Print too.

**Tests, written first**

- For random items, types, categories and movements, the categories plus "No category" equal the stock list's total and
  the balances of 1200, 1210 and 1220, for one venue and for the business.
- That still holds after a rename, a move, archiving, and archiving an item that has value.
- Migration, on a copy with mixed case, spaces and empty texts: every item keeps its category; quantities, values and
  entries are the same before and after.
- Two people adding the same name at once: one category. An unused category archives; a used one does not.
- Access: without the permission, one venue's manager, another organisation, another business's category, no plan.
- Browser: add, rename, move items, archive.

**Not included.** Categories inside categories; an account per category; one category's stock across several businesses;
menu categories (another list).

**Size: small to medium.**

## 6. Slice 3: storage places inside a venue

**Goal.** Store, kitchen and bar each have their own quantities, and stock moves between them. Done when a move lowers one
place and raises the other, and stock still equals the books.

**Decisions**

1. **Quantity per place, value per venue.** Each item keeps one average cost per venue; a place's value is its quantity at
   that cost. A move changes two quantities and no money, so it needs no journal entry. With a cost per place, a kitchen
   nobody had logged a move into would be at zero, and its sales would cost nothing.
2. **Places have a kind**, `store` or `kitchen` (a bar is a kitchen). Slice 6 needs it.
3. **Two marks, each on exactly one place of a venue**: _deliveries arrive here_ and _sales without a station take from
   here_. Both are on "Main store" at first. The receiver may choose another place for one delivery.
4. **Each kitchen station can have a place, per venue** (stations belong to the business, places to a venue). A sale takes
   stock from its line's station's place, else from the marked place. The order line already keeps its station. What is taken
   is rounded once per item **and place**.
5. A sale is never refused for stock: a place may go below zero and is shown on Needs attention. A **move**, a transfer to
   another venue and goods sent back cannot take more than the place holds (409 `NOT_ENOUGH_STOCK`).
6. **Today's stock goes to "Main store"** with the same quantity and value. Old movements get that place in the migration,
   which stops if any total differs before and after.
7. `area` (Walk-in fridge) stays: it orders the count sheet, and is not a place.
8. **Every action names a place, or takes the usual one.** Without `placeId` the API uses: deliveries, opening stock, waste
   logged by hand, transfers and goods sent back → the place where deliveries arrive; sales, their waste when an online order is
   not collected → the station's place. Stock put back after a refund, and a re-run, go to the place the sale took it from. So
   the HQ published before keeps working.
9. **Counts.** The first count counts the whole venue and puts it in the place where deliveries arrive (another place that held
   something is set to zero; no money changes by that). A regular count is of **one place**; one can be open per place. It asks
   for every active item in the place where deliveries arrive, and elsewhere for the items that were ever there; more items can
   be added while counting.
10. **A place is archived, never deleted**, and only when it holds nothing, has no mark, no station and no open count
    (409 `PLACE_IN_USE`). Names are unique in a venue whatever the case, at most 40 characters, at most 20 places.

**Data model** (tenant tables)

| Table                                        | What                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `storage_places`                             | `location_id`, `name`, `kind`, `is_receiving`, `is_sales_default` (one of each per venue), `is_active` |
| `storage_place_changes` (insert-only)        | what changed on a place or a station, before and after, who, when                                      |
| `station_places`                             | station → place, one per station and venue                                                             |
| `stock_place_levels`                         | the quantity of an item at a place: the sum of its movements there                                     |
| `stock_place_moves` + `_lines` (insert-only) | a move: from, to, note, who, when; its items and quantities                                            |
| `stock_movements`                            | `place_id`; the unique source index gets the place; kinds `place_out` and `place_in` (quantity only)   |
| `stock_counts`                               | `place_id` (regular counts; null on counts from before)                                                |

- **The database keeps the place's quantity itself**: a trigger adds each movement to `stock_place_levels`, gives a movement
  without a place the usual one, and gives every new venue its "Main store". So no code path can forget it, and the API that is
  still running while the migration is applied keeps working.
- The migration switches the insert-only trigger of `stock_movements` off for one statement that writes `place_id` and nothing
  else, and compares rows, quantities and values per item before and after. Journal entries are not touched.

**Journal entries.** None for places and moves. Every existing entry keeps its amounts: the average cost stays the venue's.

**The hourly check** also compares: the places of a venue add up to its level (`places_vs_level`).

**API and permissions.** `GET /locations/:id/storage-places` (`inventory:view` or `inventory:count`), `POST` on the same address,
`PATCH /storage-places/:id`, `PUT /locations/:id/station-places` (`inventory:places`, own venue is enough),
`GET|POST /locations/:id/place-moves` (`inventory:receive` to move; the form makes the id, 409 `MOVE_EXISTS`). Levels and movements
carry their place.

**Relay and offline.** Nothing: the Relay holds no stock. A sale made offline takes from the place its station has when the
sale arrives in the cloud.

**Screens** (mockups first): `storage-places` (`/inventory/places`: places with items and value, marks, stations, latest moves),
`place-move` (several items at once), `item-places` (`/inventory/:id`: the quantity per place), `count-place` (choose the place).
With one place the other pages look as today; with more, receiving, waste, transfers, credit notes and counts ask for it.

**Tests, written first**

- For random deliveries, moves, sales, waste, counts, refunds, credit notes and transfers over three places: places add up to the
  venue, movements to the places, the value to 1200, 1210 and 1220; a move changes no value and no entry.
- A sale takes from its station's place; an unknown station from the marked one; one order over two stations.
- A move of more than there is; from a place to itself; sent twice, also at the same moment; to an archived place.
- Migration on a copy: quantities, values and journal totals the same; a movement written the old way gets a place.
- Access: without the permission, another venue's manager, another organisation's place, no plan.
- Browser: add a kitchen, give a station its place, move stock, see both quantities.

**Not included.** A cost per place; a par level per place; moving stock on the till; requests for stock from a kitchen to the store.

**Size: large.**

## 7. Slice 4: inventory dashboard

**Goal.** Stock value, low items, suppliers and open purchase orders on one page. Done when the figures match the pages they
come from.

**Decisions**

1. `/inventory/dashboard`, first in the Inventory menu, for the chosen venue. View only.
2. **No new sums.** It calls the functions behind the stock list, the sidebar's low count, Bills, Purchase orders, Needs attention,
   Categories and Places. What two pages would each work out (open, arriving and overdue orders) becomes one shared function.
3. "Low" is per venue, as today: below par of everything the venue holds, so moving stock never makes an item low.
4. "We owe suppliers" is what is owed on this venue's bills, as on Purchase orders. What the whole business owes, and account
   2300, stay on Suppliers.
5. Before the first count there is no stock to show: the page says so and leads to Counts; orders and suppliers show already.
6. Its own permission, `inventory:dashboard` (needs `inventory:view`; owners and managers get it). Every tile links to its page.

**What it shows**

| Part                     | Figures                                                              | Same as                  |
| ------------------------ | -------------------------------------------------------------------- | ------------------------ |
| Stock value              | value, items in stock                                                | Stock items              |
| Low stock                | how many; the 8 furthest below par, with on hand and par             | Stock items, the sidebar |
| We owe suppliers         | owed, unpaid bills, overdue ones; the 5 suppliers owed most          | Bills                    |
| Open orders              | how many, their total, arriving within a week, overdue; the next 5   | Purchase orders          |
| Value by category        | each category's value and share                                      | Categories, Stock value  |
| Value by place           | each place's value (only with more than one)                         | Places                   |
| Needs attention (7 days) | sold without a recipe, sales that could not deduct, items below zero | Needs attention          |
| The hourly check         | when stock was last compared with the books, and whether it matched  | the reports' notice      |

**API.** `GET /locations/:id/inventory-dashboard` (`inventory:dashboard`, own venue, plan `inventory`). A head office: 409.

**Journal entries.** None. **Relay and offline.** Nothing.

**Migration.** Only the permission: owners, managers, and copied roles that have `inventory:manage`.

**Tests, written first.** Every figure against the API of its own page, with deliveries, waste, a low item, an overdue bill and an
overdue order in the data, before and after a move; before the first count; another venue's manager, no permission, no plan.
Browser: the page's figures equal the stock list's.

**Not included.** Charts over time (Reports has them); more than one venue at a time; choosing which tiles to see.

**Size: small.**

## 8. Slice 5: daily closing

**Goal.** Each station counts at the end of the day, a manager reviews and posts. Done when there is one closing per station
per day, booked once, even if it is sent twice.

**Decisions**

1. **It is a regular count of a station's place**, with the rules that exist: blind, submitted, reviewed, recounted, posted
   once with `countAdjustmentEntry`, a manager above $150. New: the trading day it belongs to.
2. **One per place and trading day**, by a unique index. Stations that share a place close together, or the same shelf
   would be counted twice; so a venue that wants a closing per station gives each its own place.
3. The counter and the person who posts are recorded. One person may do both, and it is shown.
4. A day is late, never lost: yesterday's closing can still be posted, dated yesterday, unless its month is locked.
5. **Counting is in HQ only** (question 6), not on the till.
6. **Places counted every day**: a kitchen place, a place a station takes from, and the one sales without a station take from.
   Other places (a store) can be closed too, but are not missing when they are not.
7. **What is expected is what the place held at the closing's moment**: when it was submitted or, for a day that is over, at the
   end of that day. It is worked out from the movements by when they happened, again when the closing is posted. So a sale that
   reaches the cloud between counting and posting is not a loss, and what moved after a late closing's day is not a difference.
8. **Never the same difference twice.** One count is in progress per place, as today. A day cannot be closed once the place has a
   later closing, or another count posted after that day: they already booked what was missing (409 `COUNTED_SINCE`). Nor
   before the opening stock (409 `BEFORE_OPENING`), nor more than 31 days back, nor in the future.
9. **Cancel a count** (new, for every regular count that is not posted): with one count in progress per place, a count begun by
   mistake would block the closing. It stays on the list as cancelled, with who and when. Once submitted, it needs
   `inventory:manage`: what is expected has been seen.
10. **Sales may be missing**: the venue's Relay is unseen for 2 minutes, has events queued, or has some set aside. The review says so and
    posting needs a second yes (409 `SALES_MISSING` without it), kept on the closing.
11. Its own permission, `inventory:closing` (needs `inventory:count`; owners and managers get it): the page, and starting a closing.
    Counting, posting and approving keep the permissions of counts.

**Screens** (`docs/design/11 phase 8/`: `daily-closing`, `closing-review`)

- `/inventory/closing`: a day (today first), its places with status, who counted, who posted and the difference, Start / Continue / Review /
  Open, and the last 14 days with how many places are posted. The count itself is the count page, titled "Closing of Mon, Dec 28, Kitchen".
- Counts lists closings among the other counts.

**API**

| Route                           | What                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /locations/:id/closings`   | `?day=`: the places of the day, the last 14 days, whether sales may be missing             |
| `POST /locations/:id/closings`  | `{ placeId, day }`: starts it, or answers the one there is, also a posted one              |
| `POST /stock-counts/:id/cancel` | Any regular count that is not posted                                                       |
| `POST /stock-counts/:id/post`   | As today; a closing takes `salesMayBeMissing: true`. The second time is 409 `COUNT_POSTED` |

**Data.** `stock_counts.closing_day`, `cancelled_at`, `cancelled_by_name`, `sales_may_be_missing`; status `cancelled`. Unique: a place and a day,
cancelled ones left out. A cancelled count never changes again (trigger), like a posted one.

**Journal entry.** The count's own (5100 against 1200-1220), dated the closing's day. A locked month: 409 `PERIOD_LOCKED`, also when
nothing has a value. Movements are dated that day too, never after its end.

**Reports.** "Since the last count" on the inventory report means other counts, not closings: with one every evening it would always
be one day.

**Relay and offline.** Nothing on the Relay. HQ needs the internet.

**Migration.** The columns and indexes, the permission for owners, managers and copied roles with `inventory:manage`. No existing count
changes.

**Tests, written first.** The same closing started and posted twice, also at once; a late one with movements since; a sale that
arrives between counting and posting; a later count refuses an earlier day; a locked month; Relay warnings; cancelling; places kept
apart; the hourly check after each; another venue, no permission, no plan. Browser: count, submit, post, see it closed.

**Not included.** Counting on the till; reminders; closings of a whole venue in one sheet.

**Size: medium.**

## 9. Slice 6: inventory accounting method

**Goal.** Each business chooses how the cost of food reaches its books. Done when one test week gives the right food cost in
all three.

| Method               | When cost is booked (Dr 5000-5020, Cr 1200-1220)                                 | A sale books cost |
| -------------------- | -------------------------------------------------------------------------------- | ----------------- |
| **Recipe** (default) | When a dish is paid, by its recipe, as today                                     | Yes               |
| **Simple**           | When stock moves from a store to a kitchen place, or is delivered straight there | No                |
| **Audit**            | When a full count is posted: opening + received − waste − closing count          | No                |

Every business stays on Recipe until its owner changes it.

**One rule behind all three.** Stock has a quantity and, apart from it, the **quantity its value is of** (`valued_milli`). The average cost
is value ÷ valued quantity. Recipe: the two are always equal. Simple: only what is in stores is valued. Audit: opening, deliveries,
waste and transfers change it; sales, returns and single counts do not. The hourly check stays the same in all three: value of the
stock = 1200 + 1210 + 1220.

| What happens                 | Recipe                     | Simple                                                                           | Audit                                   |
| ---------------------------- | -------------------------- | -------------------------------------------------------------------------------- | --------------------------------------- |
| Delivery                     | Dr 1200, Cr 2300           | The same; into a kitchen also Dr 5000, Cr 1200                                   | Dr 1200, Cr 2300                        |
| Move store → kitchen         | Nothing                    | Dr 5000, Cr 1200 at the average cost                                             | Nothing                                 |
| Move kitchen → store         | Nothing                    | Dr 1200, Cr 5000 at the average cost                                             | Nothing                                 |
| Sale                         | Dr 5000 (or 5110), Cr 1200 | Quantity only. From a store place: as Recipe, it leaves the store without a move | Quantity only                           |
| Waste by hand, not collected | Dr 5100, Cr 1200           | From a kitchen Dr 5100, Cr 5000: its cost is there already                       | Dr 5100, Cr 1200                        |
| Count or closing             | Difference on 5100         | Stores as Recipe; kitchens quantity only                                         | Quantity only, until it is a full count |
| Full count                   | -                          | -                                                                                | Dr 5000, Cr 1200: what is gone          |
| Transfer to another venue    | Value moves, no entry      | Out of or into a kitchen: against 5000 of that venue                             | Value moves, no entry                   |
| Return after a refund        | Dr 1200, Cr 5000           | Into a store as Recipe; kitchens quantity only                                   | Quantity only                           |
| Sent back to the supplier    | Dr 2300, Cr 1200           | From a kitchen Cr 5000                                                           | Dr 2300, Cr 1200                        |

A **full count** is the day on which every active place of a venue has its daily closing posted (slice 5).

**Changing without counting a cost twice**

1. The **owner** chooses the method and a future month (`inventory:method`, owners only; it can be called off until it happens). It is one
   setting for the business, so all venues change together.
2. On the last day of the old month every venue that keeps stock posts a **full count** under the old method.
3. The change happens by itself as soon as that day is over, every place has its closing for it, every Relay has sent everything, and the
   old month is not locked. HQ lists what is still missing. After 7 days without it, the change does not happen, the old method goes on,
   and HQ says so.
4. Tably posts one **change entry** per venue, for what is in the kitchen places at the average cost:

   | From → to                      | Entry for the kitchens' stock                          | Why                                                          |
   | ------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------ |
   | Recipe or Audit → Simple       | Dr 5000-5020, Cr 1200-1220, first day of the new month | It is in the kitchen and will not be booked again            |
   | Simple → Recipe or Audit       | Dr 1200-1220, Cr 5000-5020, last day of the old month  | It was booked already; put back, it is booked when used      |
   | Recipe → Audit, Audit → Recipe | None                                                   | The count is the closing of one and the opening of the other |

5. **The method follows the sale's trading day.** What was sold in the new month before the change happened is put right by the same entry,
   dated the first day: afterwards the books are as if the change had been at midnight. A sale of the old month that still arrives later
   takes no stock: the full count already has it (kept with the sale as "counted already").
6. Deductions are not run again for days before the last change (409 `BEFORE_METHOD_CHANGE`).

**Simple needs its places set up**: deliveries arrive in a store, and stations and sales without a station take from kitchens. The change
cannot be chosen while a venue is not set up so (409 `PLACES_NOT_READY`, naming it), and in Simple a place that holds stock does not change
its kind (409 `PLACE_HAS_STOCK`).

**Screens** (`docs/design/11 phase 8/`: `inventory-method`, `method-change`): HQ `/settings/inventory-method`: the method, what it means, the
change under way with what is missing per venue, the history. Profit & loss says in Audit that food cost appears with a full count, and when the
last one was. The usage report says in Simple and Audit that sales are at the average cost and not booked.

**Data.** `businesses.inventory_method`; `inventory_method_changes` (who, when, from, to, first day, status scheduled → applied / missed / called
off, once) and its venues; `valued_milli` on `stock_movements` and `stock_levels` (empty = the same as the quantity: every row there is today).

**API.** `GET /businesses/:id/inventory-method`, `POST /businesses/:id/inventory-method/changes`, `POST /inventory-method-changes/:id/cancel`. A
background job every 5 minutes looks for changes that are ready; posting a closing looks at once.

**Relay and offline.** Nothing on the Relay.

**Migration.** Columns that are empty, the two tables, the permission for owners. No existing row, value or entry changes.

**Tests, written first.** One week (deliveries, moves, sales, comps, refund, waste, counts) in all three methods with the food cost worked
out by hand; the hourly check after every step, and with random steps; every change of method, on time and late, with sales in between:
total cost = the same week without a change; not twice; a missing count, an away Relay, a locked month; only the owner.

**Risks.** In Audit the profit and loss shows almost no food cost until a count is posted. In Simple, a move nobody logs is a cost nobody
books. Dish margins and "theoretical against actual" mean less outside Recipe.

**Size: large.**

## 10. Slice 7: orders from the table by QR

**Goal.** A guest at a table sends an order, a waiter accepts or rejects it, and accepted items go on the table's bill and to
the kitchen. With a report: who answered, the result, the time to accept.

**Main decisions**

1. **A table order is a request.** Nothing reaches a bill, the kitchen or the books before a waiter accepts. The bill is paid
   at the till as always, so nothing new is posted.
2. **Two switches per venue, both off until somebody turns them on**: "Pickup orders" and "Table orders", with who turned them and when.
   Until now pickup is closed in production only because Cloudflare Turnstile has no keys; table orders need those keys, and setting them
   would have opened pickup too. With pickup off, the storefront shows the menu without a basket. Table orders also have a pause of their own.
3. Accepting adds the items to the table's open order, or opens one, at the prices of the request. Two waiters accepting at
   once give one result. An unanswered request expires after 10 minutes and the guest is told to call a waiter.
4. **No name or phone is asked**, so there is no guest data to keep. The guest sees the requests sent from their own phone, never the table's bill.

**What happens to a bill.** Only the accepted items are sent to the kitchen; what a waiter typed and did not send yet stays as it is. Accepting
clears "asked for the bill" and counts as a change of the bill (`version`), so a tablet that has it open reads it again. A bill that is partly
paid can take more items, as today. Opening a bill for an empty table asks for the number of guests (1 unless changed). Who accepted is on the
request and, for a bill it opened, on the bill.

**Codes.** Each table has one secret code (128 random bits) in its QR address, `/<storefront>/t/<code>`. A code can be renewed for one table or for
all; the old one stops at once. History: who made and who replaced each code. **QR codes already printed open the menu only and must be printed
again to take orders.** The address is a secret like a status link: it is taken out of every log.

**Protection against fake orders.** The waiter's answer comes first. Before it: the code; the human check; the storefront's opening hours; one waiting
request per table; 12 requests an hour per table; 60 in 10 minutes per address (guests share the venue's Wi-Fi, so an address alone cannot be the
limit); 30 lines and 20 of each. A photo of a code still works from home until it is renewed.

**Alcohol.** A request with an alcoholic item is marked "Check age" for the waiter.

**Relay venues.** As pickup orders do: the waiter answers on the till; the Relay writes down the claim, claims the request in the cloud, then puts it on
the bill once, with the change's events; a lost answer or a restart is finished later with the same claim. Without the Relay for 2 minutes the page
says "call a waiter". It needs Relay **0.1.9**; HQ keeps the switch off for a venue with an older one (409 `RELAY_TOO_OLD`), and the page is closed if
an older one is put in later. A request that was accepted but whose bill has not reached the cloud is marked in the report.

**Screens** (`docs/design/11 phase 8/`): `table-order` (the guest: menu, basket, "Send to the waiter", their requests), `terminal-table-orders` (waiting
requests, Accept, Reject with a reason, pause), `storefront-switches` (HQ › Storefront), `table-codes` (HQ › QR codes), `report-table-orders`.

**Data.** `storefronts.pickup_orders`, `.table_orders` (both false), `.table_paused_until`; `storefront_changes` (insert-only: who turned what);
`table_codes` (one in use per table; replaced once, never deleted); `table_requests` (lines and totals never change, one waiting per table, status
moves once from pending to accepted / rejected / expired).

**API.** Public: `POST /public/storefronts/:slug/table` (which table, open or why not), `/table/quotes`, `/table/requests`, `/table/status` (codes and tokens in the
body, never in an address). Staff: `GET /locations/:id/table-requests`, `POST /table-requests/:id/accept|reject`, `POST /locations/:id/table-pause`. Relay: the same
under `/relay/`. HQ: `PUT /locations/:id/storefront/switches`, `GET /locations/:id/table-codes`, `POST /locations/:id/table-codes/renew`,
`GET /businesses/:id/table-orders-report`.

**Permissions.** `tables:answer` (needs `pos:use`; owners, managers and staff who use the tablets), `reports:table_orders` (needs `reports:read`; owners and managers). The switches and the
codes: `storefront:manage`.

**Offline.** A tablet cut off from its Relay, or a Relay without internet, cannot see or answer requests.

**Migration.** Two tables' columns, three tables, permissions. Both switches start off for every storefront there is, so **a venue that takes pickup orders today
has to turn them on again**. In production none does (no Turnstile keys).

**Tests, written first.** Nothing on the bill, in the kitchen, in stock or in the books before accepting; the bill, tax and tickets after it, to the cent; accepted twice at
once; prices changed between; the table's own unsent items; rejected, expired, paused, closed, switch off, code renewed, table removed; every limit; no
answer names the bill, another table or another venue; permissions; a real Relay with the line cut at each step; the report.

**Risks.** Two people changing one bill at once; requests missed in a rush; alcohol, where the waiter must check age; the
first public page that ends on an open bill.

**Size: large.**

## 11. What must be published

Order for each slice: the API with its migration, then the web apps, then the Relay.

| Slice               | Migration       | Railway API | Vercel HQ | Vercel terminal     | Vercel kds | Vercel storefront | New Relay version                                    |
| ------------------- | --------------- | ----------- | --------- | ------------------- | ---------- | ----------------- | ---------------------------------------------------- |
| 1 Quick wins        | Yes             | Yes         | Yes       | –                   | Yes, fix 1 | Yes, fix 2        | Only for fix 1 at Relay venues; can wait for slice 7 |
| 2 Categories        | Yes             | Yes         | Yes       | –                   | –          | –                 | No                                                   |
| 3 Storage places    | Yes, largest    | Yes         | Yes       | –                   | –          | –                 | No                                                   |
| 4 Dashboard         | Permission only | Yes         | Yes       | –                   | –          | –                 | No                                                   |
| 5 Daily closing     | Yes             | Yes         | Yes       | Only if on the till | –          | –                 | Only if on the till                                  |
| 6 Accounting method | Yes             | Yes         | Yes       | –                   | –          | –                 | No                                                   |
| 7 Table orders      | Yes             | Yes         | Yes       | Yes                 | –          | Yes               | **Yes**                                              |

- **At a Relay venue the till and the kitchen display come from the Relay**, not from Vercel. A change to either reaches such
  a venue only with a new Relay version (0.1.8 is the last one released; 0.1.9 is prepared for slice 7).
- The repository holds no Railway or Vercel settings, so this table follows the request, not a file. How migrations run on
  the live database has to be known before slice 1 is published (question 5).
- The live host must be checked for two things before slice 7: that request logs hide status links, and that the guest's real
  address reaches the API (`TRUST_PROXY`). The storefront's own server does the first; another way of running it may not.

## 12. Later: phase 9 (listed, not designed)

Cash flow statement, customer ledger, supplier bills by age, write-off register, balance transfer, kitchen reprint audit,
second currency on printed bills, staff credit and its report, credit transfers and their report, invoices and quotations,
fixed assets.

Two of them go against earlier decisions, to settle then: "no staff credit" (2026-12-24) and "US dollars only".

## 13. Questions

### Answered (2026-12-27)

1. The report was read; it stays out of the repository.
2. Manual entries on 2300 stay allowed, shown apart from the bills.
3. Stock is bought only through purchase orders for now.
4. An item may have no category.
5. The owner runs migrations on the live database. Each one is rehearsed first on a local, separate database restored from a
   fresh live backup, never on the live one. The steps come with each release.
6. Stations count in HQ first; the till can come later.

### What the report adds to this plan

No slice changes. To know when their slice comes:

- **Daily closing**: the report wants one closing per station per day. §8 makes it one per place, so a venue that wants one per
  station gives each station its own place.
- **Print**: the report says every report. Pages without a PDF today (§4.1) are not reports on the hub and stay as they are.
- **Audit method**: the report's sum has no waste. Here logged waste goes to 5100 and the rest to 5000-5020; together they are the
  same cost.
- **Phase 9**: nobody approves their own write-off (today an owner writes off alone); a client accepts a quotation online; the
  second currency and who sets its rate, and the order of phase 9, are still to be answered.

### As they were asked

Needed for slices 1 and 2:

1. **The report.** Can it be put in `docs/`? This plan only knows the summary. **Recommendation:** yes, before slice 1.
2. **Manual entries on 2300.** Keep them allowed and show them apart, or close the account to them like 1050?
   **Recommendation:** keep them; opening debts are typed that way.
3. **Stock on a typed bill.** Only through a purchase order, or typed directly too? **Recommendation:** purchase order only
   for now; "bill and receive in one step" can be a slice of its own.
4. **An item without a category.** Allowed, or must every item have one? **Recommendation:** allowed, shown as "No category".
5. **The live database.** Who runs migrations on it, and is there a copy to rehearse on? **Recommendation:** a restored copy
   for every slice, and always for slice 3.

Needed before slice 5:

6. **Where do stations count?** In HQ on a tablet's browser (needs an HQ login), or on the till with a PIN (larger, and a new
   Relay version)? **Recommendation:** HQ first.

## 14. How each slice is built

Mockups, checked against this plan (the owner's yes was given for all of slices 2 to 7 on 2026-12-28); tests for the money and stock rules first; then the code; lint, typecheck, every test and
`pnpm test:e2e:fresh`; one commit per slice, pushed to `phase-1`, and the next slice only when
GitHub's checks are green. No deploy and no change to a live database. `CLAUDE.md`, `docs/design-map.md` and `docs/sidebar-gap-list.md` are kept true in the same
slice.
