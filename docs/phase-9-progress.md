# Phase 9 progress

One short report per slice of `docs/phase-9-plan.md`. If work stops, continue from the first slice that is not marked done. A slice starts only after the
owner's yes.

| Slice | What                                      | State                |
| ----- | ----------------------------------------- | -------------------- |
| 1     | Customer ledger, supplier bills by age    | Done                 |
| 2     | Cash flow statement, balance transfer     | Next                 |
| 3     | Write-off register, kitchen reprint audit | Waits for a yes      |
| 4     | Invoices and quotations                   | Waits for a yes      |
| 5     | Second currency on printed bills          | Waits for a yes      |
| 6     | Staff credit, credit transfers            | Waits for a decision |
| 7     | Fixed assets                              | Waits for a yes      |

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
