# Tably phase 8: mockups

**Approved and built (2026-12-27).** Slice 1 of `docs/phase-8-plan.md`, drawn like the other boards (same
tokens and shell; the real sidebar says Customers where the boards say CRM). Every name and amount is made up.

| PNG                | Screen                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `bill-new`         | HQ › Purchasing › Bills › New bill: lines, totals, the difference from the invoice             |
| `bill-detail`      | HQ: one bill with its lines, payments, credit notes and journal entry                         |
| `supplier-account` | HQ › Purchasing › Suppliers: what is owed, on 2300 Accounts payable                           |
| `customer-account` | HQ › Customers: what a customer owes, on 1050 Owed by guests                                  |
| `report-print`     | HQ: Print beside Export on a report, and what it says when there are too many rows             |
| `report-print-pdf` | What Print opens: the PDF, with the business, the days, the totals and the page numbers        |

**Slice 2 (§5), approved and built 2026-12-28.**

| PNG                      | Screen                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `stock-categories`       | HQ › Inventory › Categories: items, value and share of each, No category, the total, the history |
| `stock-category-dialogs` | Rename (a name already taken) and Archive (its items move first)                                |
| `stock-items-category`   | HQ › Inventory › Stock items with the category filter                                           |
| `stock-value-category`   | HQ › Reports › Inventory › Stock value, by category                                             |

**Slice 3 (§6), built 2026-12-28.**

| PNG              | Screen                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------- |
| `storage-places` | HQ › Inventory › Places: what each place holds, its marks, the stations, moves, history |
| `place-move`     | Move stock: several items at once, never more than the place has                       |
| `item-places`    | A stock item: the quantity in each place, one average cost, movements with their place |
| `count-place`    | HQ › Inventory › Counts: a count is of one place                                       |

**Slice 4 (§7), built 2026-12-28.**

| PNG                   | Screen                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `inventory-dashboard` | HQ › Inventory › Dashboard: value, low items, orders on their way, suppliers owed, problems |

**Slice 5 (§8), built 2026-12-28.**

| PNG              | Screen                                                                   |
| ---------------- | ------------------------------------------------------------------------ |
| `daily-closing`  | HQ › Inventory › Daily closing: the places of a day and the last 14 days |
| `closing-review` | The review of a closing while sales may still be missing                 |

**Slice 6 (§9), built 2026-12-28.**

| PNG                | Screen                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `inventory-method` | HQ › Settings › Inventory method: the three methods, a change under way, the history          |
| `method-change`    | Changing the method: what happens, and whether every venue is set up for it                   |

**Slice 7 (§10), built 2026-12-28.**

| PNG                     | Screen                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `table-order`           | The guest's page of a table: menu, "Send to the waiter", what this phone sent        |
| `terminal-table-orders` | Terminal › Table orders: accept, reject with a reason, pause                         |
| `storefront-switches`   | HQ › Storefront: pickup orders and table orders, each on or off                      |
| `table-codes`           | HQ › QR codes while table orders are on: made, renewed                               |
| `report-table-orders`   | HQ › Reports › Operations › Table orders: who answered, the result, the time to accept |

## What the pictures assume

- The bar with the three figures of 2300 shows only to people who may open the books (`finance:view`) for all locations.
- An account is a link for people with `finance:view`, plain text for others. Nobody chooses another one.
- The blue and yellow notes on `customer-account` and `report-print` explain the picture; the yellow text shows only when it happens.

## Built differently

- `supplier-account`: no "See the $250.00" button. The name 2300 Accounts payable opens its ledger.
- `customer-account`: the page keeps its layout and names the account on the Guest credit card. Guest credit names it too.
- `report-print`: a report that is too long says so in the tab Print opened, with a link to export to Excel.

- `table-order`: on a phone a bar at the bottom leads to the order, so the guest does not have to scroll back up.

## Files

`screens/`: one PNG per board at 2x. `source/`: its static HTML, generated. `tools/`: change a board in `boards.mjs` or `boards-slice-*.mjs`, then run
`node "docs/design/11 phase 8/tools/render.mjs"`.
