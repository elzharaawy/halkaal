# Phase 9 progress

One short report per slice of `docs/phase-9-plan.md`. If work stops, continue from the first slice that is not marked done. A slice starts only after the
owner's yes.

| Slice | What                                      | State                 |
| ----- | ----------------------------------------- | --------------------- |
| 1     | Customer ledger, supplier bills by age    | Done                  |
| 2     | Cash flow statement, balance transfer     | Done                  |
| 3     | Write-off register, kitchen reprint audit | Done                  |
| 4     | Invoices and quotations                   | Next: waits for a yes |
| 5     | Second currency on printed bills          | Waits for a yes       |
| 6     | Staff credit, credit transfers            | Waits for a decision  |
| 7     | Fixed assets                              | Waits for a yes       |

## Slice 1: customer ledger, and supplier bills by age

**What works.** What every customer owed at the start and end of any days, and what was charged, refunded, paid, written off and paid back between
them. A statement per customer, with every movement and the balance after it, to print. Unpaid supplier bills on any day: not due, 1 to 30, 31 to 60, 61
to 90 and over 90 days late. Payments to suppliers over any days, credit notes apart. The page says whether customers equal account 1050, and bills
(with what was typed by hand) account 2300.

**Where.** Reports > Finance > Customer ledger (`/reports/customer-ledger`), the statement behind each name and on the customer's page; Reports > Finance >
Supplier bills by age (`/reports/supplier-aging`). Export and Print on all of them; bills by age can be e-mailed on a schedule.

**Permissions.** `reports:customer_ledger` (whole business only) and `reports:supplier_aging`: owners, managers, bookkeepers. Roles of the business's own get
them when they already change customers or bills, or hire bookkeepers.

**Migration.** `0149_debt_reports`: the two permissions. No table, column, bill or entry changes.

**Tests.** Typecheck and lint clean; unit tests pass; API 753 of 753 (15 new for this slice, and `money-agrees` now compares both reports with 1050 and
2300 today, yesterday and 40 days ago after every random step); `pnpm test:e2e:fresh` 77 of 77. Two sidebar tests were brought up to date: Reports has a
Finance group of its own now, and a manager sees exactly these two finance reports. Two others stopped once when this PC ran out of memory and pass on a rerun.

**Decisions**

- Both reports only read. Nothing is posted.
- A payment undone in a later month stays in its own month; the later month takes it back. A closed month keeps its figures.
- A bill still open is in no figure; one line says how much is on such bills. Guest credit does count it, so the two pages differ by that line.
- The books are compared only over all locations, and for suppliers only for people who may see the books.
- A bookkeeper sees both reports but cannot open a customer or change a bill.
- The customer ledger is never e-mailed: it holds guests' names.

## Slice 2: cash flow statement, and balance transfer

**What works.** One statement that says why there is more or less cash than at the start of any days: opening cash, operating, investing and financing,
closing cash, for all locations or one. Card payments not yet paid out are cash on a line of their own. Every line opens its entries, and an entry the
journal. The page says whether it adds up to the cash accounts in the books. A form moves whole balances or parts from one or more accounts to another
of the same type, shows both sides before it posts, and can be changed or deleted from the journal like any manual entry.

**Where.** Finance > Statements > Cash flow (`/finance/cash-flow`, also on the report hub; Export, Print, by e-mail on a schedule). Finance > Books >
Transfer balances (`/finance/transfer`, and a button on the journal). What an account counts as: Finance > Chart of accounts, "In the cash flow".

**Permissions.** `finance:cash_flow` and `finance:transfer` (whole business only): owners and bookkeepers. Roles of the business's own get the first when
they may see the books, the second when they may write in them.

**Migrations.** `0150_cash_flow`: `accounts.cash_flow`, `manual_entry_requests.form` (both empty for what exists) and the table `account_changes` (who changed
an account, insert-only). `0151_cash_flow_rules`: its rules and the two permissions. No entry or balance changes.

**Tests.** Typecheck and lint clean; unit tests pass; API 774 of 774 (`cash-flow.test.ts` is new; `money-agrees` now posts entries by hand and random
transfers too, some sent twice, and compares the cash flow with the cash accounts by day, for the venue and for entries of no location after every random
step); `pnpm test:e2e:fresh` 78 of 78. One slice 1 test was brought up to date: it replays the permissions of both migrations, as an upgrade does. After
the full run the finance tabs were made to fit a laptop's screen; the browser tests that open finance pages were run again and pass.

**Decisions**

- The cash flow posts nothing. A transfer posts one manual entry, by the form's own id: sent twice, it counts once.
- When a balance changed since the page was opened, nothing moves and the new balances are shown.
- When something else is posting to the same accounts at that moment, the transfer gives way and asks to be sent again; a sale never waits for long or fails.
- The drawer, card money, cash in transit, guests' accounts, stock, tips, sales tax, supplier bills and payroll accounts cannot be transferred: a record
  stands behind each.
- An account left out for one look counts as any other account: money moved to it shows as a line.

## Slice 3: write-off register, and kitchen reprint audit

**What works.** Giving up a debt takes two people: one asks, another agrees, and only the yes posts. One page lists what waits, what was written off, what was
undone and what was turned down, with who and when, and says whether it equals account 6600. At a Relay venue the till prints a kitchen ticket again with a
reason. The paper says REPRINT when the ticket had printed, PRINTED LATE when it never came out. HQ lists every one, also those made while the internet
was down.

**Where.** Asking: the customer's page, "Write off…". Agreeing: Reports > Finance > Write-off register (`/reports/write-offs`, with a count in the sidebar).
Printing again: the till, tap a sent item, "Print again". The list: Reports > Operations > Kitchen reprints (`/reports/operations/reprints`). Export and Print
on both; reprints can be e-mailed on a schedule.

**Permissions.** `reports:write_offs` (whole business only): owners, bookkeepers. `reports:kitchen_reprints`: owners, managers. Roles of the business's own get
the first when they may write off debts or hire a bookkeeper, the second when they may void. Asking is `customers:manage`, agreeing `customers:write_off`.

**Migrations.** `0152_write_offs_reprints`: the tables `write_off_requests` and `kitchen_reprints`, and who undid a guest credit record.
`0153_write_offs_reprints_rules`: their rules and the two permissions. No entry or balance changes. Not rehearsed on a live backup yet.

**Relay.** 0.1.10 is prepared with table orders and reprints, not released. Older ones go on working; the page names those venues.

**Tests.** Typecheck and lint clean; unit tests pass, the Relay's 86 among them; API 802 of 802 (`write-offs.test.ts` is new; `money-agrees` now asks, agrees,
turns down, takes back and undoes at random, and compares the register with 6600 and the customer ledger after every step); `pnpm test:e2e:fresh` 77 of 78, and
the last one passes twice on its own: the storefront test needs about its whole 30 seconds and ran out of them with three parts at once. It has 60 now, with every check as it was.
The browser test that wrote off a debt in one step now has a manager ask and an owner agree.

**Decisions**

- Nobody agrees to their own request, unless nobody else with an HQ login may agree at that moment. The register then says "Own approval".
- When the guest paid in between and owes less, nothing posts and the request goes on waiting.
- Deleting a customer takes their waiting request back.
- A reprint is a record of its own: it changes nothing on the order, and holds no guest name or note.
- An older cloud sets a reprint aside instead of losing it, so the API is published before the Relay.
