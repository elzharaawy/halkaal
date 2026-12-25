# Phase 4 plan: inventory and purchasing

Status: **approved** (2026-12-21), with the answers to the seven questions in §12 written into the plan. Slice 0
(designs, `docs/design/04 inventory/`, reviewed and approved) is done; slices 1 (catalogue), 2 (stock ledger core and the first count), 3 (purchasing), 4 (recipes), 5 (deduction on sale), 6 (waste and transfers), 7 (regular counts, returns, credit notes, re-run of
deductions) and 8 (reports and the reconciliation job) are built: the phase is complete (see §10).

Same shape as `docs/relay-plan.md`: one main decision, the rules in a pure package, the ledger rules, then slices
that are each one commit with all checks green. Terms and conventions come from `CLAUDE.md` (integer money, UUIDv7,
`withTenant` + RLS, posted entries are immutable, US dollars only).

## 1. Goal

A restaurant knows what it has, what it paid for it, what each dish costs, and what it should have left:

- **Stock**: what is on hand at each location, in the units the kitchen thinks in (grams, millilitres, each), and
  what it is worth.
- **Suppliers and purchase orders**: order from a supplier, receive what arrives (in full or in part), and owe the
  supplier for it.
- **Recipes**: what goes into each menu item (and each modifier), with yields, so the cost of a dish is known.
- **Automatic deduction**: every sale takes its ingredients out of stock and posts the cost of sales.
- **Stock counts**: count the shelves, see the difference against what the system expected, and book it.

The books stay true to the rule in `CLAUDE.md`: **every purchase and stock movement posts a balanced journal
entry**, and at any time **stock value = the balance of the inventory accounts** (1200 food, 1210 beverage, 1220 packaging). A test
checks that (§7).

Not goals for this phase (listed again in §13): lot and expiry tracking, FIFO costing, barcode scanning, forecasting
and automatic reordering, supplier e-mail or EDI, stock working offline on the tablets, production batches,
multi-currency purchases.

## 2. The main decision: stock belongs to the cloud, sales feed it

The Relay phase made the Relay the only writer of a location's live data (orders, payments, shifts). Stock is
**not** live data in that sense, and putting it on the Relay would multiply the hardest problem there (two writers,
conflicts, a second copy of recipes and costs). So:

```
tablets ──► Relay ──events──►  Cloud applies the sale (ledger)  ──same transaction──►  stock deduction
                               ▲
HQ (web, any device) ──────────┘   receiving, purchase orders, counts, waste, recipes: cloud-only writers
```

- **Stock, purchasing and recipes are cloud data**, written from HQ (and later from a tablet over the internet).
  There is one writer for each, so no conflict rules are needed.
- **A sale takes stock out when the cloud applies it**, in the same transaction that posts the sale: both when the
  paid order arrives as a Relay event (`payment.captured` that pays the bill) and when it is paid through the cloud
  API. Online and offline venues therefore deduct the same way, and a Relay outage only delays the deduction.
- **The Relay and the tablets do not need stock to trade.** A sale is never refused or held because of stock
  (§11, decision 3). Showing stock to the floor ("86 when it runs out") comes last (slice 8) and rides the existing
  HQ-data snapshot, read-only.
- **The time of a deduction is the time of the sale on the tablet** (`occurredAt`, which now stays the tablet's own
  time when the order was taken offline; Relay plan §10, "Terminal offline queue"). Recipes are effective-dated and
  the deduction uses the recipe valid at that time, so a recipe edited today does not rewrite last week.

Locations without a Relay are the same: the route that pays the order calls the same deduction.

## 3. Words

| Term              | Meaning                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Stock item**    | Something bought and counted: "Tomatoes, San Marzano", "Mozzarella", "Sparkling water 750 ml", "Takeaway box". Per **business**.                                               |
| **Base unit**     | The unit stock is kept in: `g`, `ml` or `each`. Recipes use it too, so no conversion happens at sale time.                                                                     |
| **Purchase unit** | What the supplier sells: "case of 12 × 750 ml" = 9 000 ml. Each stock item has one or more, each with a factor to the base unit.                                               |
| **Stock level**   | Quantity and value of one stock item **at one location**. The location is the unit of stock, like the unit of a drawer.                                                        |
| **Movement**      | One signed change to a stock level: receipt, sale, waste, count adjustment, transfer, opening balance. Insert-only, like payments.                                             |
| **Recipe**        | What one portion of a menu item (or one modifier option) uses: stock items and sub-recipes, with a yield. Per business, versioned.                                             |
| **Sub-recipe**    | A prepared item made from stock items (a sauce, a dough) and used in other recipes. It has a yield and becomes a stock item itself.                                            |
| **Count**         | A stock take: a session in which someone counts, blind, and the difference against expected is booked. The **first count** at go-live is the opening stock (§11, decision 10). |

## 4. Quantities and money

Same discipline as the rest of the product: **no floats anywhere near stock or money.**

- Quantities are `BIGINT` **thousandths of the base unit** (`qty_milli`): 1 500 g of flour is `1_500_000`. A pizza
  uses 180 g of mozzarella: `180_000`. Fractions of a gram are real in a kitchen (a pinch of saffron is 0.2 g).
- Costs are **integer cents of value**, never a per-unit price stored as a rounded number. A stock level holds
  `qty_milli` and `value_minor`; the average cost is `value_minor / qty_milli`, computed when needed.
  - A receipt adds quantity and its **total** cost.
  - An issue (sale, waste, count loss) takes `round_half_even(value × issued / on_hand)`, and **an issue that
    empties the stock takes exactly what is left**, so nothing is lost or invented and value never goes below zero
    while quantity is positive. It is the same idea as the last refund line giving back exactly what is left.
- `@tably/domain` money helpers are used as they are (`multiply`, `allocate`). New helpers for quantities
  (`Quantity` in milli-units, parse "1.5 kg" into base units, format back) live next to `Money` with fast-check
  properties.
- Purchase prices are per purchase unit in cents ("$38.40 per case"); the cost of a receipt line is
  `unit price × units received`, in whole cents, so a receipt never has a fractional-cent total.

## 5. One copy of the rules: `packages/stock`

Pure, no I/O, like `@tably/ledger` and `@tably/pos-core`. The API (and later anything else) loads records, calls it,
saves the result.

- `receive(level, { qtyMilli, valueMinor })`, `issue(level, qtyMilli)`, `adjustTo(level, countedMilli)` → the new
  level and the movement (quantity, value). Property tests: the sum of movement values equals the level's value;
  issuing everything leaves zero quantity and zero value; no cent appears or disappears over any sequence.
- `explode(recipe, portions, options, lookup)` → the stock items and quantities one sale uses, with sub-recipes
  expanded (cycle check on save, depth limit), yields and waste factors applied, modifier recipes added.
- `portionCost(recipe, costs)` → cost of one portion (for the margin report); items without a cost are reported, not
  guessed.
- `countVariance(expected, counted)`, `convert(purchaseUnit, quantity)`.
- Throws `StockError(status, code, message)`, sent by the API like `AppError`/`PosError`.

Ledger side: new builders in `@tably/ledger` next to `saleEntry()` and `cashMovementEntry()`:

| Builder                  | Debit                            | Credit                       | `source`                                                                                                                     |
| ------------------------ | -------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `openingStockEntry()`    | 1200 / 1210 / 1220 inventory     | 3900 opening balance equity  | `stock_opening` (posted by the first count: the difference from what deliveries booked; less than that debits cost of sales) |
| `itemOpeningEntry()`     | 1200 / 1210 / 1220 inventory     | 3900 opening balance equity  | `stock_item_opening` (stock on hand when an item is added)                                                                   |
| `goodsReceiptEntry()`    | 1200 / 1210 / 1220 inventory     | 2300 accounts payable        | `goods_receipt`                                                                                                              |
| `supplierPaymentEntry()` | 2300 accounts payable            | 1100 bank (or 1000 cash)     | `supplier_payment`                                                                                                           |
| `stockSaleEntry()`       | 5000 / 5010 / 5020 cost of sales | 1200 / 1210 / 1220 inventory | `stock_sale`                                                                                                                 |
| `wasteEntry()`           | 5100 waste and spoilage          | 1200 / 1210 / 1220 inventory | `stock_waste`                                                                                                                |
| `countAdjustmentEntry()` | 5100 (loss) or inventory         | inventory or 5100 (gain)     | `stock_count`                                                                                                                |
| `stockReturnEntry()`     | 1200 / 1210 / 1220 inventory     | 5000 / 5010 / 5020           | `stock_return`                                                                                                               |
| `supplierCreditEntry()`  | 2300 accounts payable            | inventory (+ cost of sales)  | `supplier_credit`                                                                                                            |
| `deductionRerunEntry()`  | cost of sales or inventory       | inventory or cost of sales   | `stock_rerun`                                                                                                                |

The split follows the stock item's category: food, beverage or **packaging** (takeaway boxes, bags, cups: a stock item
that recipes can use). The chart already has 1200/1210 and 5000/5010; **1220 Inventory - packaging** and **5020 Cost of
sales - packaging** are new (a chart migration for existing businesses, like 0022). **Cleaning supplies are not stock**:
they are expenses, entered on a supplier bill against an expense account (a new **6300 Cleaning and supplies**) and
never counted or put in recipes. Entries
are dated the **trading day of the event** (`dayOf(occurredAt)`, like Relay sales). The journal's unique source index
makes each of them post once, which is what makes retries and replays safe (§8).

## 6. Data model (Postgres; every table below is a tenant table)

All carry `org_id NOT NULL` with composite foreign keys `(parent_id, org_id)`, RLS enabled and forced in a new SQL
migration, and an entry in `TENANT_TABLES` (the checklist in `CLAUDE.md`). Business-level tables add
`business_id`; location-level ones add `location_id`.

| Table                                  | Level    | What                                                                                                                                                                                       |
| -------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stock_items`                          | business | name, sku, `category` (food, beverage, packaging → inventory account), `base_unit`, `par_milli`, `is_active`, `is_prepared` (a sub-recipe's output)                                        |
| `stock_item_units`                     | business | purchase units: name, `factor_milli` to the base unit, default flag                                                                                                                        |
| `suppliers`                            | business | name, contact, `payment_terms_days`, notes, `is_active`                                                                                                                                    |
| `supplier_items`                       | business | which supplier sells which stock item: supplier sku, purchase unit, `last_price_minor`                                                                                                     |
| `purchase_orders` + `_lines`           | location | number (per location, like order numbers), supplier, status, expected date; lines in purchase units with price                                                                             |
| `goods_receipts` + `_lines`            | location | **insert-only**: what actually arrived (can be partial, over, under), links the PO line                                                                                                    |
| `supplier_bills` + `supplier_payments` | location | what is owed and what was paid; payments are insert-only                                                                                                                                   |
| `stock_levels`                         | location | `qty_milli`, `value_minor` per (location, stock item); updated in the same transaction as its movement                                                                                     |
| `stock_movements`                      | location | **insert-only**: kind, signed `qty_milli`, signed `value_minor`, `occurred_at`, `recorded_at`, source type/id                                                                              |
| `recipes` + `recipe_lines`             | business | one per menu item or modifier option or prepared item; `valid_from`; lines: stock item or sub-recipe, `qty_milli`, `waste_ppm`; `yield_milli`                                              |
| `stock_counts` + `_lines`              | location | a count session: `kind` (`first` = opening stock, or `regular`), scope, status (open, counted, posted), counted quantities, **unit cost on a first count**, variance after a regular count |
| `stock_deduction_issues`               | location | sales that could not deduct fully (no recipe, archived item) so they are visible, never lost                                                                                               |

Details that matter:

- `stock_movements` is insert-only (no UPDATE/DELETE for `tably_app`, plus a trigger), exactly like `payments`.
  A mistake is corrected by a reversing movement, never an edit. A unique index on
  `(location_id, stock_item_id, source_type, source_id)` backs up idempotency the same way the journal source
  index does.
- `stock_levels` is a **cache of the movements** (sum of quantity and value). A test recomputes it from the
  movements and compares; a reconciliation query does the same in production (§7).
- Posted counts, goods receipts and bills cannot change (trigger, like closed shifts). Corrections are new rows.
- Recipes are never deleted or edited in place once a sale could have used them: an edit writes a new `valid_from`
  row. Archiving a stock item that a recipe uses is refused, or the recipe line is shown as "needs attention".
- Menu items already exist per business and carry modifier options with ids that **order lines snapshot**
  (`modifiers[].optionId`), so a recipe can be applied to a past order from the order alone. No change to orders is
  needed.
- Permissions (re-run `pnpm db:seed` after adding; seed upserts system roles): **`inventory:receive`** (receive
  goods against a purchase order, log waste) and **`inventory:count`** (run stock counts), both given to managers by
  default (decision from the review). For everything else this plan proposes **`inventory:view`** (see stock, costs and
  reports) and **`inventory:manage`** (catalogue, suppliers, purchase orders, bills, recipes, approving a count):
  one namespace instead of six permissions (**confirmed** in the review of the designs). Location-scoped managers can receive and
  count at their location; the catalogue, suppliers and recipes are **business-wide**, like the menu.

## 7. Invariants (tested, and checked in production)

1. **Stock value = the ledger.** For each business and each inventory account, the sum of `stock_levels.value_minor`
   of the items mapped to it equals that account's journal balance. A fast-check test runs random sequences of
   receipts, sales, waste and counts against the API and compares; a scheduled reconciliation job does it for real
   data and raises an HQ notice on a difference.
2. **Levels = movements.** Every level equals the sum of its movements.
3. **A movement exists iff its entry exists** (same source id), so neither can be posted without the other, and
   neither twice.
4. **No money or quantity is created by rounding.** Property tests on `receive` / `issue` over long random sequences.
5. **Replaying a sale does nothing.** Applying the same paid-order event twice (the Relay's duplicate-delivery drill)
   deducts once.

## 8. How a sale deducts (the part that touches the Relay phase)

In `apps/api/src/relay/apply.ts` (events) and the payment route (cloud-paid orders), the code that already posts
`saleEntry()` when a payment brings the balance to zero also calls `deductForSale(order)`:

1. For each non-void line, find the recipe for the menu item **valid at the event's `occurredAt`**, add each chosen
   modifier option's recipe, multiply by the line quantity, `explode()` sub-recipes.
2. For every stock item used: an `issue` at the order's location, a `sale` movement (`source_type = 'sale'`,
   `source_id` = order id), and one `stockSaleEntry()` per order for the total cost, split by food/beverage.
3. Lines without a recipe deduct nothing and add a `stock_deduction_issues` row ("no recipe"); stock that goes
   negative is allowed (§11, decision 3) and flagged; a failing deduction (an item archived mid-flight) is recorded
   as an issue.

Rules that keep the Relay guarantees intact:

- Deduction runs in a **savepoint inside the same transaction** as the sale. If it throws, the savepoint rolls back,
  the issue is recorded, and **the sale still posts**. A stock problem must never put a sale in `sync_quarantine`.
- The journal source index and the movement unique index make a replayed event a no-op (invariant 5); the Relay's
  `last_seq` check already stops most replays before they get here.
- Refunds do **not** put ingredients back (the food was made). A manager can book a return to stock as an explicit
  movement (slice 6). Voiding a sent line before payment books no stock; if the kitchen made it, the staff log it as
  waste (slice 6 adds a "was it made?" choice later).
- A paid order cannot change, so deduction is computed once per order; **a recipe fixed later can re-run the
  deduction for a date range** as reversing movements plus new ones (slice 7), never by editing movements.

## 9. HQ screens and designs

There are **no designs yet** for inventory or purchasing. `CLAUDE.md` says to open the design before building a
screen, so **slice 0 is the designs** (below). Until they exist nothing UI-related starts. Screens (HQ, desktop
first; receiving and counts must work on a tablet browser):

- **Inventory**: stock items (search, category, on hand, value, par), item detail (units, suppliers, movements),
  opening balances.
- **Suppliers**: list, detail with the items they sell and their price history.
- **Purchasing**: purchase orders (draft → sent → received), receive-against-PO screen (quantity, price check),
  bills and payments.
- **Recipes**: on a menu item (and modifier option): ingredient lines, yield, **cost per portion and margin**.
- **Counts and waste**: start a count (all / one category / one area), blind entry, review the difference, post;
  quick waste entry with a reason.
- **Reports**: stock on hand and value, usage by period, theoretical vs actual (what sales say was used vs what the
  counts say), waste, price changes, low stock.

Each screen is entered in `docs/design-map.md` with its image and status like the rest. Components are reused from
`packages/ui` (`StatTile`, `StatusPill`, tables, dialogs); a count entry pad reuses `AmountPad`/`PinPad` patterns.

## 10. Slices (each its own commit, all checks green)

0. **Designs and decisions** (done, approved): this document approved with the answers in §12; HQ boards
   for the screens in §9 in `docs/design/04 inventory/`, recorded in `docs/design-map.md`.
1. **Catalogue** (built): `stock_items`, `stock_item_units`, `suppliers`, `supplier_items` (schema, migration with RLS,
   `TENANT_TABLES`, API with Zod schemas in `@tably/domain`, permissions, seed), HQ pages for items and suppliers,
   quantity helpers and their property tests. Chart migration: make sure 1200, 1210, 2300, 5000, 5010, 5100 exist
   in every business's chart, and add 1220, 5020 and 6300 to the template and to existing charts (like 0022 did for
   drawer cash). Permissions `inventory:*`.
   Demo data: a small stock catalogue for the demo menu.
2. **Stock ledger core and the first count** (built): `packages/stock` (`receive`, `issue`, `adjustTo`, property tests),
   `stock_levels`, `stock_movements` (insert-only, trigger), `stock_counts` (kind `first`): the **first count** is how
   opening stock gets in (count each item, give its unit cost; posting it writes the opening movements and
   `openingStockEntry`; only one first count per location, a second needs a manager and is a regular count), invariants
   1 to 4 as tests. No sales yet.
3. **Purchasing** (built): purchase orders (draft, send, print/copy text, cancel), receiving against a PO with partial and
   over/under quantities, `goodsReceiptEntry`, supplier bills and `supplierPaymentEntry` (a payment can come from the
   bank or from the drawer as a paid-out, linking `cash_movements`). Last price per supplier item updates on
   receipt; a price jump over a threshold is flagged on the receipt screen.
4. **Recipes** (built): `recipes`/`recipe_lines` with `valid_from`, sub-recipes (cycle check, depth limit), yields and
   waste, modifier recipes, `explode()` and `portionCost()`, HQ recipe editor on the menu item, cost per portion and
   margin on the menu list.
   Decided while building: `valid_from` is a timestamp (a version starts when it is saved, so two edits on one day never
   clash); waste is on top of the quantity (125 g at 3% takes 128.75 g); a prepared item with a recipe is expanded into
   its ingredients when sold (production batches are not in this phase, §13); costs are the location's average cost, else
   the last supplier price, and items with neither are listed as missing.
5. **Automatic deduction on sale** (built): `deductForSale` in the cloud payment route and in `relay/apply.ts` (§8), the
   savepoint, `stockSaleEntry`, `stock_deduction_issues` and its HQ list. Tests in `relay-sync.test.ts`: duplicate
   delivery, a dropped line mid-sync, replacement of a Relay, an offline day (sales deduct with the **offline**
   times and the recipe of that day), a recipe changed during an outage.
   Decided while building: deduction starts at a location once its first count is posted (before go-live there is no
   stock to take from); the sale's time is when it was paid (`occurredAt` of the payment that closed it); an archived
   ingredient is left out and recorded, the rest deducts; a delivery into negative stock settles the shortfall's cost.
6. **Waste, transfers and returns**: waste log with reasons, `wasteEntry`, transfer between two locations of the
   same business (two linked movements; both locations are in one business and one chart, so no journal entry),
   return to stock after a refund, supplier credit.
   **Built** (waste and transfers). Decided while building: both need the location's first count (409 `INVENTORY_NOT_LIVE`);
   logging waste and sending stock need `inventory:receive` at the location (and access to the receiving one); waste may take
   stock below zero (a count will put it right; below zero it costs nothing); a transfer may not send more than the sender holds
   (`NOT_ENOUGH_STOCK`), leaves at the average cost and arrives with that value, and settles a receiver's shortfall like a
   delivery (`stock_shortfall` entry, id = the transfer). The transfer form is a button on the stock item's page.
   **Moved to slice 7**: return to stock after a refund (a gain at a chosen value, the same shape as a count gain) and supplier
   credit notes (they reduce what a bill owes, and bills are insert-only, so they need a credit table of their own).
7. **Regular stock counts**: count sessions (the first count already exists from slice 2) with a **blind count** (expected quantities hidden until submitted, like the
   cash drawer), variance, a tolerance above which a manager must approve (like `CASH_TOLERANCE_MINOR`),
   `countAdjustmentEntry`, recount, count history; re-run of deductions for a corrected recipe (§8).
   **Built**, with the two items moved from slice 6. Decided while building:
   - A regular count covers everything, one storage area or one category; one regular count is open at a time per location.
     Counting needs the first count posted (409 `INVENTORY_NOT_LIVE`).
   - **Submit** freezes what was expected at that moment (`expected_milli` per line); blanks are refused unless the counter
     chooses "count blank as zero". Posting applies counted − expected, so sales between submit and post are not lost.
   - A loss leaves at the average cost; a gain comes in at the average cost, else the last supplier price.
   - Tolerance: a net loss above **$150** (`COUNT_TOLERANCE_MINOR`) needs `inventory:manage` or a manager's PIN; a recount of
     chosen lines after submit always does (the expected values have been seen).
   - A **credit note** is against one bill: for goods it names one item on that bill; with a quantity sent back the stock
     leaves at book value, as an allowance (no quantity) it lowers the stock value by at most what is on hand, and whatever
     is not inventory goes to cost of sales. An expense bill's credit goes back to the bill's expense account. More than
     the bill still owes is 409 `MORE_THAN_OWED`; a bill's balance is total − paid − credited.
   - A **return to stock** needs a refund on the order (409 `NOT_REFUNDED`), at most what the sale took (409
     `MORE_THAN_TAKEN`), and comes back at the value it left with (`giveBack`, proportional, the last part returns the rest).
   - A **re-run of deductions** takes paid orders in a date range (at most 31 days, after inventory went live) and compares
     what their sales took with what **today's** recipes take; each difference is a `correction` movement (source
     `sale_rerun`, id = order:run) and one `deductionRerunEntry` for the run. Needs `inventory:manage`. "Sold without a
     recipe" issues covered by a re-run (and now having a recipe) leave the attention list.
8. **Reports and the floor**: stock value, usage, theoretical vs actual, waste, price history, low stock list;
   the reconciliation job and its HQ notice; optional: stock-out list in the Relay snapshot so an item whose
   ingredient hits zero is 86'd on the tablets, read-only and off by default per business.
   **Built** (without the optional stock-out list). Decided while building:
   - One report answer feeds the five tabs (`GET /locations/:id/inventory-report?range=7d|30d|count`). Ranges are
     the last 7 or 30 days or since the latest posted count (30 days when there is none); sales use the trading days of
     the range.
   - Theoretical usage = what sales took (sale movements, re-run corrections, less returns). Actual = theoretical +
     waste + count differences, which equals opening + received + transfers - closing for every item (tested). Price
     changes compare each delivery with the previous one from the same supplier, item and unit.
   - The low stock list (below par) is a card on the Stock value tab, not a tab of its own.
   - Reconciliation: an hourly BullMQ job (`stock-reconcile`, one scheduler however many API processes) checks every
     business that keeps stock and stores the result in `stock_reconciliations` (insert-only); "Check now" does the
     same by hand (`inventory:manage`). HQ shows a warning on `/inventory` and the reports when the latest check
     failed. The job finds businesses through `stock_reconcile_targets()`, a SECURITY DEFINER function that returns
     ids only.
   - **Not built**: the stock-out list in the Relay snapshot (optional, off by default in the plan); it can come with
     the next Relay work.

Slices 1 to 5 are the useful core (know what you have, buy it, cost it, deduct it). 6 to 8 round it out and can be
reordered.

## 11. Decisions

Approved by the review of 2026-12-21: 2, 4, 5 and 7 as written here; 3 is the review's answer 3 and 7's tax rule is
answer 4; 10 to 13 come from the review's answers (§12). The rest are proposals nobody objected to.

1. **Stock is cloud-owned** (§2). The Relay phase's single-writer rule is not extended to stock.
2. **Weighted average cost** per location and stock item. Simple, no layers, easy to reconcile, and what most
   independent restaurants expect. FIFO and lots are a later option behind the same `receive`/`issue` interface.
3. **A sale is never refused or held for stock.** Stock may go negative; it is flagged and visible. (Blocking sales
   on a stock count that is wrong would stop a restaurant trading.)
4. **Deduct when the order is paid**, not when it is sent. It matches the ledger rule that sales post at payment,
   and keeps voids and cancellations simple. Food made and then voided is waste, logged by hand (§8).
5. **Recipes are per business, versioned by date**; stock levels are per location. A location may not have its own
   recipe in this phase.
6. **Units**: three base units (`g`, `ml`, `each`), purchase units with factors; US customary (lb, oz, gal) are
   display and entry conversions only, stored in base units.
7. **Purchases post to accounts payable at receiving**, not at order and not at invoice: the stock is ours when it is
   in the building. A bill that differs from the receipt posts the **difference** to inventory (price variance moves
   the average cost), not to an expense account.
8. **Counts are blind** and adjustments above a tolerance need a manager, mirroring cash counts.
9. **Naming**: this is phase 4 (the name comes from the request; the roadmap does not say what phase 3 is). The
   module is `stock` in code, "Inventory" and "Purchasing" in the product.
10. **Opening stock is a first stock count at go-live** (answer 6): counted quantities with a unit cost each, posted
    as opening movements (Dr inventory / Cr 3900 Opening Balance Equity; 3000 owner's equity before 2026-12-26). No spreadsheet import in this phase.
11. **Purchase tax is part of the cost** (answer 4): a receipt takes the supplier's tax and fees as an amount
    spread over its lines with `allocate` (never losing a cent) into each item's cost. The payable is the full
    amount; there is no input-tax account and no reclaim.
12. **Packaging is stock** (answer 7): category `packaging`, accounts 1220 / 5020, usable in recipes (a "takeaway box"
    on the takeaway modifier or on the item). **Cleaning supplies are expenses**: bill lines against 6300, no
    quantities, no counts.
13. **Receiving and counting are permissions** (answer 5): `inventory:receive`, `inventory:count`, managers by default.
    The screens are HQ in a tablet browser (a dedicated PWA is not built).

## 12. Questions and the answers (2026-12-21)

1. **Costing**: **weighted average cost, not FIFO** (decision 2).
2. **Deduction timing**: **deduct stock on payment** (decision 4, §8).
3. **Recipes per location**: **one recipe per item for the whole business**; no per-location recipes for now
   (decision 5).
4. **Tax on purchases**: **US sales tax paid on purchases is part of the item's cost**; no input tax to reclaim
   (decision 11).
5. **Who receives and counts**: new permissions **`inventory:receive` and `inventory:count`, given to managers by
   default** (§6, decision 13).
6. **Opening stock**: **from a first stock count at go-live** (decision 10, slice 2).
7. **Other stock categories**: **packaging is a stock item** and can go in recipes; **cleaning supplies are expenses**,
   not stock (decision 12).

## 13. Not in this phase

Lot numbers and expiry dates; FIFO/LIFO costing; barcode scanning and label printing; sales forecasting and
automatic reorder suggestions; sending purchase orders by e-mail or EDI and reading supplier invoices; stock on the
Relay (offline receiving and counts); production batches with their own costing; multi-currency purchases; allergen
and nutrition data from recipes; storefront stock ("sold out" online) beyond the optional slice 8 stock-out list.

## 14. Required before the first real venue uses it

- **The first count reviewed** by the owner (what is counted, and at what cost, at go-live becomes the books' inventory).
- **Invariant 1 running** (stock value = ledger) with an HQ notice, and a documented way to explain a difference.
- **A recipe coverage report**: which sold items have no recipe, so "cost of sales is low" is never a surprise.
- **Permissions checked**: counts and waste by staff, purchasing and recipe changes by managers only.
- **A rehearsal**: a full offline day with a Relay, synced, with the deduction times and values checked against a
  hand calculation, as was done for the Relay's failure drills.
