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

**Slice 4 (§7), drawn 2026-12-28.** 4a = invoices, built 2026-12-28; 4b = quotations, built 2026-12-29.

| PNG | Part | Screen |
| --- | --- | --- |
| `invoices` | 4a | `/invoices`: drafts, to be paid, late, paid |
| `invoice-new` | 4a | `/invoices/new`: work outside the till, typed in lines |
| `invoice-bills` | 4a | `/invoices/new`: bills already on the account; posts nothing |
| `invoice-issue` | 4a | The dialog before issuing: number, days, what posts |
| `invoice` | 4a | `/invoices/:id`: issued, its credit note and e-mails |
| `invoice-credit` | 4a | `/invoices/:id`: the credit note dialog |
| `invoice-paper` | 4a | The PDF a customer gets |
| `invoice-settings` | 4a | `/settings/invoices`: how to pay, numbers, changes |
| `sales-invoices` | 4a | `/reports/sales`: the Invoices channel |
| `quotations` | 4b | `/quotations` |
| `quotation-new` | 4b | `/quotations/new`: lines as on an invoice |
| `quotation-send` | 4b | The dialog before sending: last day, e-mail |
| `quotation-guest` | 4b | Storefront `/q/<token>`: the customer answers |
| `quotation-yes` | 4b | `/quotations/:id` after a yes |

**Slice 5 (§8), drawn and built 2026-12-29.**

| PNG | Screen |
| --- | --- |
| `second-currency` | `/settings/second-currency`: the rate, on or off, the rounding |
| `second-currency-jump` | The same, a rate far from the last one |
| `receipt-second-currency` | The paper and the till's receipt screen |

**Slice 6 (§9), drawn and built 2026-12-29.**

| PNG | Screen |
| --- | --- |
| `staff-credit` | `/staff/credit`: the accounts, on or off, against 1060 |
| `staff-account` | `/staff/credit/:id`: bills, repayments, what may be done |
| `staff-credit-wages` | The same: paid back from wages |
| `credit-transfer-ask` | A customer's page: asking to move a debt |
| `credit-transfers` | HQ › Reports › Finance › Credit transfers: what waits, what was moved |
| `staff-credit-report` | HQ › Reports › Finance › Staff credit: by person, against 1060 |
| `terminal-staff-credit` | The till: a bill on a staff account, with a manager's PIN |

**Slice 7 (§10), drawn and built 2026-12-29.**

| PNG | Screen |
| --- | --- |
| `fixed-assets` | HQ › Finance › Fixed assets: the register on any day, against 1500 less 1590 |
| `fixed-asset-add` | Adding one: how it is in the books today |
| `fixed-asset` | One asset: what it posted, who did what |
| `fixed-asset-sell` | The same: sold or scrapped |
| `supplier-bill-asset` | A supplier bill with an equipment line |

## Files

`screens/`: one PNG per board at 2x. `source/`: its static HTML, generated. `tools/`: change a board in `boards-slice-*.mjs`, then run
`node "docs/design/12 phase 9/tools/render.mjs"`.
