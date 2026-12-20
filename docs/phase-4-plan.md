# Phase 4 plan: inventory and purchasing

Status: **draft for approval** (2026-12-21). Nothing in this document is built. Decisions are in §11; the open
questions in §12 need an answer before slice 1.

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
entry**, and at any time **stock value = the balance of the inventory accounts** (1200 food, 1210 beverage). A test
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

| Term              | Meaning                                                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Stock item**    | Something bought and counted: "Tomatoes, San Marzano", "Mozzarella", "Sparkling water 750 ml". Per **business** (like the menu).    |
| **Base unit**     | The unit stock is kept in: `g`, `ml` or `each`. Recipes use it too, so no conversion happens at sale time.                          |
| **Purchase unit** | What the supplier sells: "case of 12 × 750 ml" = 9 000 ml. Each stock item has one or more, each with a factor to the base unit.    |
| **Stock level**   | Quantity and value of one stock item **at one location**. The location is the unit of stock, like the unit of a drawer.             |
| **Movement**      | One signed change to a stock level: receipt, sale, waste, count adjustment, transfer, opening balance. Insert-only, like payments.  |
| **Recipe**        | What one portion of a menu item (or one modifier option) uses: stock items and sub-recipes, with a yield. Per business, versioned.  |
| **Sub-recipe**    | A prepared item made from stock items (a sauce, a dough) and used in other recipes. It has a yield and becomes a stock item itself. |
| **Count**         | A stock take: a session in which someone counts, blind, and the difference against expected is booked.                              |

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

| Builder                  | Debit                     | Credit                   | `source`           |
| ------------------------ | ------------------------- | ------------------------ | ------------------ |
| `openingStockEntry()`    | 1200 / 1210 inventory     | 3000 owner's equity      | `stock_opening`    |
| `goodsReceiptEntry()`    | 1200 / 1210 inventory     | 2300 accounts payable    | `goods_receipt`    |
| `supplierPaymentEntry()` | 2300 accounts payable     | 1100 bank (or 1000 cash) | `supplier_payment` |
| `stockSaleEntry()`       | 5000 / 5010 cost of sales | 1200 / 1210 inventory    | `stock_sale`       |
| `wasteEntry()`           | 5100 waste and spoilage   | 1200 / 1210 inventory    | `stock_waste`      |
| `countAdjustmentEntry()` | 5100 (loss) or inventory  | inventory or 5100 (gain) | `stock_count`      |

The food/beverage split follows the stock item's category (the chart already has 1200/1210 and 5000/5010). Entries
are dated the **trading day of the event** (`dayOf(occurredAt)`, like Relay sales). The journal's unique source index
makes each of them post once, which is what makes retries and replays safe (§8).

## 6. Data model (Postgres; every table below is a tenant table)

All carry `org_id NOT NULL` with composite foreign keys `(parent_id, org_id)`, RLS enabled and forced in a new SQL
migration, and an entry in `TENANT_TABLES` (the checklist in `CLAUDE.md`). Business-level tables add
`business_id`; location-level ones add `location_id`.

| Table                                  | Level    | What                                                                                                                                            |
| -------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `stock_items`                          | business | name, sku, `category` (food, beverage, other → inventory account), `base_unit`, `par_milli`, `is_active`, `is_prepared` (a sub-recipe's output) |
| `stock_item_units`                     | business | purchase units: name, `factor_milli` to the base unit, default flag                                                                             |
| `suppliers`                            | business | name, contact, `payment_terms_days`, notes, `is_active`                                                                                         |
| `supplier_items`                       | business | which supplier sells which stock item: supplier sku, purchase unit, `last_price_minor`                                                          |
| `purchase_orders` + `_lines`           | location | number (per location, like order numbers), supplier, status, expected date; lines in purchase units with price                                  |
| `goods_receipts` + `_lines`            | location | **insert-only**: what actually arrived (can be partial, over, under), links the PO line                                                         |
| `supplier_bills` + `supplier_payments` | location | what is owed and what was paid; payments are insert-only                                                                                        |
| `stock_levels`                         | location | `qty_milli`, `value_minor` per (location, stock item); updated in the same transaction as its movement                                          |
| `stock_movements`                      | location | **insert-only**: kind, signed `qty_milli`, signed `value_minor`, `occurred_at`, `recorded_at`, source type/id                                   |
| `recipes` + `recipe_lines`             | business | one per menu item or modifier option or prepared item; `valid_from`; lines: stock item or sub-recipe, `qty_milli`, `waste_ppm`; `yield_milli`   |
| `stock_counts` + `_lines`              | location | a count session: scope, status (open, counted, posted), counted quantities, variance after the count                                            |
| `stock_deduction_issues`               | location | sales that could not deduct fully (no recipe, archived item) so they are visible, never lost                                                    |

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
- Permissions (re-run `pnpm db:seed` after adding; seed upserts system roles): `stock:view`, `stock:manage` (items,
  waste), `stock:count`, `purchasing:manage` (suppliers, orders, bills), `purchasing:receive`, `recipes:manage`.
  Location-scoped managers can run stock and receiving at their location; catalog, suppliers and recipes are
  **business-wide**, like the menu.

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

0. **Designs and decisions**: this document approved; HQ designs for the screens in §9 drawn (or an explicit "build
   to the design system, record deviations" decision); answers to §12.
1. **Catalogue**: `stock_items`, `stock_item_units`, `suppliers`, `supplier_items` (schema, migration with RLS,
   `TENANT_TABLES`, API with Zod schemas in `@tably/domain`, permissions, seed), HQ pages for items and suppliers,
   quantity helpers and their property tests. Chart migration: make sure 1200, 1210, 2300, 5000, 5010, 5100 exist
   in every business's chart (the template has them; older charts get a migration, like 0022 did for drawer cash).
   Demo data: a small stock catalogue for the demo menu.
2. **Stock ledger core**: `packages/stock` (`receive`, `issue`, `adjustTo`, property tests), `stock_levels`,
   `stock_movements` (insert-only, trigger), `LedgerService` use for `openingStockEntry`, opening balances in HQ,
   invariants 1 to 4 as tests. No sales yet.
3. **Purchasing**: purchase orders (draft, send, print/copy text, cancel), receiving against a PO with partial and
   over/under quantities, `goodsReceiptEntry`, supplier bills and `supplierPaymentEntry` (a payment can come from the
   bank or from the drawer as a paid-out, linking `cash_movements`). Last price per supplier item updates on
   receipt; a price jump over a threshold is flagged on the receipt screen.
4. **Recipes**: `recipes`/`recipe_lines` with `valid_from`, sub-recipes (cycle check, depth limit), yields and
   waste, modifier recipes, `explode()` and `portionCost()`, HQ recipe editor on the menu item, cost per portion and
   margin on the menu list.
5. **Automatic deduction on sale**: `deductForSale` in the cloud payment route and in `relay/apply.ts` (§8), the
   savepoint, `stockSaleEntry`, `stock_deduction_issues` and its HQ list. Tests in `relay-sync.test.ts`: duplicate
   delivery, a dropped line mid-sync, replacement of a Relay, an offline day (sales deduct with the **offline**
   times and the recipe of that day), a recipe changed during an outage.
6. **Waste, transfers and returns**: waste log with reasons, `wasteEntry`, transfer between two locations of the
   same business (two linked movements; both locations are in one business and one chart, so no journal entry),
   return to stock after a refund, supplier credit.
7. **Stock counts**: count sessions with a **blind count** (expected quantities hidden until submitted, like the
   cash drawer), variance, a tolerance above which a manager must approve (like `CASH_TOLERANCE_MINOR`),
   `countAdjustmentEntry`, recount, count history; re-run of deductions for a corrected recipe (§8).
8. **Reports and the floor**: stock value, usage, theoretical vs actual, waste, price history, low stock list;
   the reconciliation job and its HQ notice; optional: stock-out list in the Relay snapshot so an item whose
   ingredient hits zero is 86'd on the tablets, read-only and off by default per business.

Slices 1 to 5 are the useful core (know what you have, buy it, cost it, deduct it). 6 to 8 round it out and can be
reordered.

## 11. Decisions proposed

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

## 12. Open questions (need an answer before slice 1)

1. **Costing**: is weighted average good enough, or does anyone need FIFO or lot costing on day one?
2. **Deduction timing**: paid (proposed) or sent to the kitchen? Sent is closer to when food is used but needs a
   reversal path for cancellations and voids.
3. **Recipes per location**: do two locations of one business ever make the same dish differently?
4. **Tax on purchases**: sales tax paid to suppliers is treated as part of the cost (proposed, simplest for US
   restaurants). Is any input-tax tracking needed?
5. **Who receives and counts**: HQ in a tablet browser (proposed for slices 3 and 7), or a dedicated terminal-style
   PWA with a PIN? A PWA means more work and offline questions.
6. **Opening stock**: loaded by an opening count (proposed: slice 2 opening balances posted Dr inventory / Cr equity)
   or by importing a spreadsheet?
7. **Other stock categories**: do packaging and cleaning supplies belong in stock (an "other" category with its own
   accounts) or stay expenses?

## 13. Not in this phase

Lot numbers and expiry dates; FIFO/LIFO costing; barcode scanning and label printing; sales forecasting and
automatic reorder suggestions; sending purchase orders by e-mail or EDI and reading supplier invoices; stock on the
Relay (offline receiving and counts); production batches with their own costing; multi-currency purchases; allergen
and nutrition data from recipes; storefront stock ("sold out" online) beyond the optional slice 8 stock-out list.

## 14. Required before the first real venue uses it

- **Opening balances reviewed** by the owner (what is counted at go-live becomes the books' inventory).
- **Invariant 1 running** (stock value = ledger) with an HQ notice, and a documented way to explain a difference.
- **A recipe coverage report**: which sold items have no recipe, so "cost of sales is low" is never a surprise.
- **Permissions checked**: counts and waste by staff, purchasing and recipe changes by managers only.
- **A rehearsal**: a full offline day with a Relay, synced, with the deduction times and values checked against a
  hand calculation, as was done for the Relay's failure drills.
