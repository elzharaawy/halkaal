# Phase 9 progress

One short report per slice of `docs/phase-9-plan.md`. If work stops, continue from the first slice that is not marked done. The owner
approved slices 4b to 7 on 2026-12-29, to be built one after the other.

| Slice | What                                      | State |
| ----- | ----------------------------------------- | ----- |
| 1     | Customer ledger, supplier bills by age    | Done  |
| 2     | Cash flow statement, balance transfer     | Done  |
| 3     | Write-off register, kitchen reprint audit | Done  |
| 4a    | Invoices                                  | Done  |
| 4b    | Quotations                                | Done  |
| 5     | Second currency on printed bills          | Done  |
| 6     | Staff credit, credit transfers            | Done  |
| 7     | Fixed assets                              | Done  |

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
`0153_write_offs_reprints_rules`: their rules and the two permissions. No entry or balance changes. Rehearsed on 2026-12-28 on a copy of the live backup: 152 → 154, only those changes, and
every report equals the books.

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

## Slice 4a: invoices

**What works.** Two kinds of invoice. For work outside the till (catering, room hire): typed in lines, a draft first, and issuing it puts the sale and its tax in the books once. For
bills already on a customer's account: a list for the customer that posts nothing. Both are a PDF to download or send by e-mail. Payments are recorded on the customer's
page as before and go to the oldest due first, so an invoice shows by itself whether it is paid or late. A credit note gives back all or part of a typed invoice.
Customers who pay no sales tax can be marked, with the reason and certificate number on the invoice.

**Where.** Customers > Invoices (`/invoices`, Export and Print), "New invoice" there and on the customer's page. How to pay, terms and numbers: Settings > Invoices. Billing address,
tax number and "pays no sales tax": the customer's Edit form. In the reports: an "Invoices" line in the sales summary, exempt sales on the sales tax page.

**Permissions.** `invoices:view`: owners, managers, bookkeepers. `invoices:manage`: owners, managers (a venue's manager for their venue). `invoices:credit`: owners. The settings are
`business:manage`: owners. Roles of the business's own get the first two when they may change customers, the third when they may write off debts.

**Migrations.** `0154_invoices`: eight new tables, and on customers the billing address, tax number and exemption (empty for everybody). `0155_invoices_rules`: their rules, account 4020 where
that code is free, a settings row per business and the three permissions. No entry, bill or balance changes. **Not rehearsed on a live backup yet.**

**Tests.** Typecheck and lint clean; unit tests pass; API 828 of 828 (`invoices.test.ts` is new; `money-agrees` now drafts, issues, credits, pays and withdraws invoices at random and
compares sales with the profit and loss and customers with 1050 after every step); `pnpm test:e2e:fresh` 79 of 79 (`invoices.spec.ts` is new). Two tests were brought up to
date: one made an account of its own with the code 4020, one replays the permissions of every migration, as an upgrade does. The random money test has 3 minutes instead of 30 seconds, because it does more.

**Decisions**

- Numbers start at INV-000001 and have no gaps, also when many are issued at once and some fail. The owner may change the first number until the first invoice is issued.
- Typed invoices count in net sales, tax and total, on their own line. Orders, average bill, hours, items, staff and a customer's visits and spending stay the till's.
- Typed invoices take no stock, so they are left out of the inventory report's food cost.
- A credit note is dated today or any day since the invoice, never in a locked month.
- An invoice for bills can be withdrawn with a reason. It keeps its number.
- Many states tax by the place of delivery. Tably does not work that out, and the form says to ask the accountant.

**For the accountant to confirm**

- Issued invoices keep the customer's name and address after the customer is deleted. E-mail addresses they were sent to are removed.

## Slice 4b: quotations

**What works.** A priced offer for a customer: lines as on an invoice, a heading, a note and a last day. Sending gives it a number and a secret link, to copy or to e-mail with the
PDF. The customer opens it on any phone, without an account, and says yes or no with their name. A yes makes a draft invoice, once; a person looks at it and issues it. Only then
does anything reach the books. A change is a new version with a new link, and the old link says so. An answer given by phone can be written down by staff, with both names.

**Where.** Customers > Quotations (`/quotations`), "New quotation" there and on the customer's page. The sidebar counts accepted ones whose invoice is still a draft. The customer's page:
`<storefront site>/q/<secret>`.

**Permission.** `quotations:manage`: owners, managers (a venue's manager for their venue). Roles of the business's own get it when they may change customers.

**Migrations.** `0156_quotations`: five new tables, the quotation of an invoice and the last quotation number. `0157_quotations_rules`: their rules and the permission. No entry, bill,
invoice or balance changes. **Not rehearsed on a live backup yet.**

**Tests.** Lint and typecheck clean; every unit test in all 14 packages; API 848 of 848; browser, on a fresh database: 80 of 80 in three parts. No test was weakened or skipped.

**Found and fixed on the way**

- On a phone, "No, thank you" sent the no at once instead of asking why first.
- Sending a change that somebody had dropped meanwhile answered as if it had been sent.
- Recording a payment at a venue whose day had not started yet kept tomorrow's date, and the form refused it without saying why. The date now follows the venue.

**Decided by recommendation, for the owner to look at**

- Any customer may get a quotation, also without a guest credit account. Issuing the invoice after a yes needs one, and the page says so.
- A quotation can be changed while it waits, after a no and after its last day; not after a yes or once withdrawn.
- Staff may write down an answer given by phone also after the last day.
- When a tax rate changed between the yes and the invoice, the draft keeps the accepted amounts and says that the rate changed.
- Nobody gets an e-mail when a customer answers; the count in the sidebar shows it.

## Slice 5: second currency on printed bills

**What works.** One line under the total of a printed bill: "about SOS 58,500 (rate 571.5)". It is on the Relay's printer, on the browser's print and on the till's receipt screen.
The rate is typed by hand. A bill keeps the rate it was first printed with, also after the rate changes or the line is turned off. Off for every business until the owner turns it on.
No payment, report, drawer or journal entry changes: the money test prints bills between random sales, refunds and debts, and every figure is what it was without.

**Where.** Settings > Second currency (`/settings/second-currency`): the rate, on or off, the rounding, how it looks, and who typed every rate. The sidebar counts a rate older than a day.

**Permission.** `currency:rate` types the rate: owners and managers. Turning it on or off and the rounding: whoever may change the business (owners).

**Migrations.** `0158_second_currency`: two new tables, for rates and for what each bill was printed with. `0159_second_currency_rules`: their rules and the permission. No order, payment, balance or
entry changes. **Not rehearsed on a live backup yet.**

**Relay.** 0.1.11 is prepared, not released. An older one goes on printing without the line, and the page names those venues.

**Tests.** Lint and typecheck clean; every unit test in all 14 packages; API 862 of 862; browser, on a fresh database: 81 of 81 in three parts. No test was weakened or skipped.

**Decided by recommendation, for the owner to look at**

- The amount is rounded to 100 shillings to start with. The owner may choose 1 to 5,000.
- A bill printed before the line was turned off keeps it when it is printed again. A bill first printed while it was off gets the line only if it is printed again after it was turned on.
- The manager of one venue may type the rate, although it counts for the whole business: somebody has to do it each day.
- A rate 20% or more away from the last one is asked about again before it is saved.
- Printing with the browser's own menu instead of the Print button keeps no rate.

## Slice 6: staff credit and credit transfers

**What works.** The owner turns staff credit on, opens an account for somebody with a limit and the days until a bill is due, and the till can then put a bill on it. A manager who is somebody else has to
agree to every bill. It is paid back in cash, by card, by bank or from wages; giving it up needs two people, as for guests. A debt can move between two customers, or between two staff: one asks, another
agrees, and only then it posts. What staff owe equals account 1060, what customers owe still equals 1050, and a transfer changes neither. Off for every business until the owner turns it on.

**Nobody approves their own.** Compared by person, not by role or venue, also for a lone owner: no bill on one's own account by one's own approval, no repayment, limit, hold, write-off or transfer of one's own.

**Wages.** Tably never suggests or decides a deduction. Whoever records the repayment names a posted pay run and says how much of what it already took off was for this debt; never more than the run took off, and never twice.

**Where.** Staff > Staff credit (`/staff/credit`) and each person's page; "Move debt…" on a customer's or a staff account's page; Reports > Finance > Credit transfers and Staff credit; at the till under
"Guest credit", marked Staff.

**Permissions.** `staff_credit:manage` and `credit:transfer`: owners. `reports:staff_credit` and `reports:credit_transfers`: owners and bookkeepers.

**Migrations.** `0160_staff_credit_transfers`: two new tables, and new columns that start empty or off. `0161_staff_credit_transfers_rules`: their rules, the permissions and account 1060 Owed by staff, with a
zero balance. No bill, payment, balance or entry changes. **Not rehearsed on a live backup yet.**

**Relay.** In 0.1.11, prepared and not released. An older one is not sent the staff accounts, and the page names those venues.

**Tests.** Lint and typecheck clean; every unit test in all 14 packages; API 885 of 885; browser, on a fresh database: 82 of 82 in three parts. No test was weakened or skipped.

**Found and fixed on the way**

- A till's PIN session could reach HQ's routes for undoing a repayment and taking back a write-off request. They now need an HQ sign-in.
- A business that already uses 1060 for something of its own keeps it, can still type entries on it, and is told that staff credit cannot be turned on.

**Decided by recommendation, for the owner to look at**

- Every bill on a staff account needs a manager, not only those over the limit.
- Over the limit, on hold or after they left: refused, also with a manager's PIN. The owner changes the limit in HQ.
- A new account starts at $100.00 and 30 days.
- The till shows what a colleague owes only to people who may approve.
- A lone owner cannot agree to a transfer they asked for themselves: a manager asks.
- Going over the receiver's limit is shown to whoever agrees, and allowed. A moved debt keeps its oldest due day.
- A transfer cannot be undone once the receiver has paid part of it: move it back with a new one.

**For the accountant.** Taking money off wages is limited by law and differs per state. A debt given up for staff may count as pay.

## Slice 7: fixed assets

**What works.** A register of what the business owns: what each thing cost, what it has lost in value, and what is left, on any day. Each month's loss posts by itself on the last day of the month. Something sold or scrapped
leaves the register, with the gain or loss worked out before it is recorded. A supplier bill can have an equipment line. The page says whether the register equals account 1500 less 1590, and lists apart what is on 1500 and
not in the register.

**Never booked twice.** Adding asks how the thing is in the books today: on 1500 already (nothing posts), entered as an expense (it moves, no money moves), paid from the bank, or owned before Tably. For the last two Tably looks
for the same amount within 60 days and asks "Is it this one?" first. A line cannot be used for more than its amount. An asset has each month once: the database refuses a second one.

**Where.** Finance > Fixed assets (`/finance/assets`), with Export and Print; Purchasing > Bills, on a line for equipment.

**Permissions.** `assets:view` and `assets:manage`: owners and bookkeepers, for the whole business.

**Migrations.** `0162_fixed_assets`: five new tables and one new column on accounts, empty. `0163_fixed_assets_rules`: their rules, the permissions and the accounts a business does not have yet (1500, 1590, 6700, 6710), with a zero
balance. No balance, entry, bill or expense changes. **Not rehearsed on a live backup yet.**

**Relay.** Nothing changes.

**Tests.** Lint and typecheck clean; every unit test in all 14 packages; API 913 of 913 (28 new for this slice, and `money-agrees` now buys, moves, sells and undoes assets between its random steps and compares the register with 1500 less 1590 after each one); browser, on fresh databases: 83 of 83 in three parts.
Two older tests list accounts and were brought up to date: 1590 is one of Tably's own, and a bill offers the equipment account. One browser part stopped before its first test because Windows could not open a cache file, and passed when run again. No test was weakened or skipped.

**Decided by recommendation, for the owner to look at**

- A business's own account 1500 is used as it is when its name says equipment, furniture or fixed assets. If a number is taken by something else, Tably takes the next free one.
- Whole months only: the first month counts in full, the month it is sold not at all.
- Money for something sold goes into the bank, not into the drawer.
- Cost, value at the end and months cannot be changed later: undo the asset and add it again. Name, kind and note can.
- Equipment on a supplier bill stays with the suppliers in the cash flow statement; the page says so.

**For the accountant.** This is loss in value for the books, not for the tax return. Sales tax on used equipment that is sold is not worked out.
