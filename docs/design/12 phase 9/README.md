# Tably phase 9: mockups

Slices of `docs/phase-9-plan.md`, drawn like the other boards (same tokens and shell; the real sidebar says Customers where the boards say
CRM). Every name and amount is made up.

**Slice 1 (§4), built 2026-12-28.**

| PNG                  | Screen                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `customer-ledger`    | HQ › Reports › Finance › Customer ledger: opening, charged, paid and closing, against 1050 |
| `customer-statement` | One customer's statement: every movement with its balance                                  |
| `supplier-aging`     | HQ › Reports › Finance › Supplier bills by age: five groups, on any day, against 2300      |
| `supplier-payments`  | Its second tab: payments by bank or from the drawer, credit notes apart                    |

**Slice 2 (§5), built 2026-12-28.**

| PNG | Screen |
| --- | --- |
| `cash-flow` | HQ › Finance › Cash flow: opening cash, three parts, closing cash, against the books |
| `cash-flow-line` | One line's entries, with what each did to cash |
| `balance-transfer` | HQ › Finance › Transfer balances: accounts, amounts, destination, what will post |
| `account-cash-flow` | An account in the chart: what it counts as in the cash flow, and its changes |

**Slice 3 (§6), built 2026-12-28.**

| PNG | Screen |
| --- | --- |
| `write-off-register` | HQ › Reports › Finance › Write-off register: what waits, what was written off, against 6600 |
| `write-off-ask` | A customer's page: asking to write off a debt |
| `write-off-waiting` | The same page while the request waits for somebody else |
| `write-off-decide` | Agreeing: what is owed now, what stays, what posts |
| `write-off-own` | A lone owner, who agrees to their own |
| `kitchen-reprints` | HQ › Reports › Operations › Kitchen reprints: by person, and every ticket |
| `terminal-print-again` | The till: printing a ticket again, with a reason |
| `kitchen-reprint-paper` | What comes out of the kitchen printer |

## Files

`screens/`: one PNG per board at 2x. `source/`: its static HTML, generated. `tools/`: change a board in `boards-slice-*.mjs`, then run
`node "docs/design/12 phase 9/tools/render.mjs"`.
