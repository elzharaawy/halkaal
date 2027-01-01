# Phase 9 plan: who owes what, where the cash went, and the rest of the finance pages

Status: **approved 2026-12-28**. Slices 1 (§4), 2 (§5), 3 (§6), 4, invoices and quotations (§7), 5 (§8), 6 (§9) and 7 (§10) are built: all of them. On 2026-12-29 the owner approved slices 4b to 7 in one go, each still
written out before it is built (§13). The answers to the questions are in §13. Progress and results: `docs/phase-9-progress.md`.

It covers what phase 8 left for later (`docs/phase-8-plan.md` §12) and the rest of the owner's report "System improvements and missing
things" (2026-12-26), which stays out of the repository. Same shape as the other phase plans. Terms and conventions come from `CLAUDE.md`
(integer cents, UUIDv7, `withTenant` + RLS, posted entries never change, US dollars, tax on top). `docs/somalia-plan.md` does not exist.

## 1. Goal

- What every customer owed, was charged and paid between two days, and what is owed to suppliers by age, both equal to the books (slice 1).
- Where the cash came from and went, and moving balances between accounts without typing a journal entry (2).
- Every debt given up and every kitchen ticket printed again, with who and why (3).
- Invoices and quotations for customers who do not pay at a till (4).
- The bill also shows a second currency; the books stay in dollars (5).
- Staff may owe money, and a debt can move from one person to another (6).
- What the business owns, and what it loses in value each month (7).

## 2. Already built: not built again

Checked in the code on 2026-12-28.

| Asked for                      | What there is                                                                                                                                             | What is missing                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Customer ledger                | `/customers/:id` lists bills, payments and write-offs; `/guest-credit` shows today's balances by how late, compared with 1050                             | Opening and closing between two days, for all customers; a statement to print   |
| Supplier bills by age          | `/purchasing/bills` marks overdue bills; `/purchasing/suppliers` shows what each is owed and compares the total with 2300                                 | Columns by age, a past day, payments to suppliers in one list, export and print |
| Entering and paying bills      | `/purchasing/bills/new`, paid in full or in part (phase 8 slice 1)                                                                                        | Nothing                                                                         |
| Cash flow statement            | Nothing                                                                                                                                                   | All of it                                                                       |
| Balance transfer               | Bank deposits and card payouts have forms; the rest is a manual entry (`/finance/journal/new`), with Change and Delete by linked opposite entries         | A form that reads the balances and makes the entry                              |
| Write-off register             | Write-offs with reason, who and when, per customer; account 6600; owners only                                                                             | One list, and a second person's yes                                             |
| Kitchen reprint audit          | The Relay prints kitchen tickets. "Print again" on the venue PC resends jobs that **failed**; it keeps no record of who. The till cannot reprint a ticket | The reprint itself and its record                                               |
| Invoices, quotations           | Nothing. Mail with attachments, PDF files and receipt numbers exist                                                                                       | All of it                                                                       |
| Second currency                | A `currency` column on money tables, dollars only                                                                                                         | A rate, and the second amount on receipts                                       |
| Staff credit, credit transfers | Payroll deductions (2420) come in with the provider's results                                                                                             | All of it; "no staff credit" was decided on 2026-12-24                          |
| Fixed assets                   | Manual entries with an automatic reversal                                                                                                                 | All of it                                                                       |

## 3. Decisions for the whole phase

1. **Reports read, they do not post.** A report adds up what the records and the journal already say, and shows beside its total whether it equals
   the account.
2. **A day is the day in the books**: the date of the journal entry, also for a sale that arrived late. So every report of this phase agrees with
   the general ledger for the same days, and a past period does not change unless somebody posts into it.
3. **Every money action posts one balanced entry; posted entries are never edited.** A mistake is undone with the opposite entry, linked to the first.
4. **Who and when** is saved with every record: name, membership id, time. Records are insert-only or have an insert-only history.
5. **Sent twice, booked once.** Every form that moves money makes its own id; the same again answers the first result, other content is 409.
6. **Each new page has its own permission.** A migration gives it out, because the live database is not seeded again:

   | Slice | Permission                            | Page or action                           | By default                                                    |
   | ----- | ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------- |
   | 1     | `reports:customer_ledger`             | Customer ledger and statements           | Owner, Manager, Bookkeeper, own roles with `customers:manage` |
   | 1     | `reports:supplier_aging`              | Supplier bills by age, supplier payments | Owner, Manager, Bookkeeper, own roles with `inventory:manage` |
   | 2     | `finance:cash_flow`                   | Cash flow statement                      | Owner, Bookkeeper, own roles with `finance:view`              |
   | 2     | `finance:transfer`                    | Balance transfer                         | Owner, Bookkeeper, own roles with `finance:manage`            |
   | 3     | `reports:write_offs`                  | Write-off register                       | Owner, Bookkeeper, own roles with `customers:write_off`       |
   | 3     | `reports:kitchen_reprints`            | Kitchen reprint audit                    | Owner, Manager, own roles with `orders:void`                  |
   | 4a    | `invoices:view`, `:manage`, `:credit` | Invoices; credit notes (§7.6)            | Owner; Manager without credit notes; Bookkeeper reads         |
   | 4b    | `quotations:manage`                   | Quotations                               | Owner, Manager                                                |
   | 5     | `currency:rate`                       | Set the second currency and its rate     | Owner, Manager                                                |
   | 6     | `staff_credit:manage`                 | Staff credit, its limits and its report  | Owner                                                         |
   | 6     | `credit:transfer`                     | Move a debt, and the report              | Owner                                                         |
   | 7     | `assets:manage`                       | Fixed assets                             | Owner, Bookkeeper                                             |

   **Nobody gives a role that may do more than their own** (the rule in `assertWithin`). A role of the business's own that hires people today must
   therefore get what the roles it hires get, or it can no longer hire them. Phase 8 found this in slice 7; here it is a test of every slice.

7. **New system accounts** come with their slice's migration and are skipped where the business already uses the code, as in migration 0110.
8. **Mockups first**, in `docs/design/12 phase 9/`, entered in `docs/design-map.md`, checked against this plan before a screen is built.

## 4. Slice 1: customer ledger, and supplier bills by age

**Goal.** Between any two days: opening balance, charges, payments and closing balance per customer, with a statement to print. On any day: unpaid
supplier bills by supplier and by age, and the payments made. Done when all customers add up to account 1050, and unpaid bills (with what was
typed by hand) to account 2300.

### 4.1 Decisions: customer ledger

1. **Columns**: opening + charged − refunded − paid − written off + paid back = closing. Below zero the guest is in credit.
2. **Amounts come from the records, days from their journal entries.** A bill counts on the day its sale entry is dated (`order`), a refund on its
   `refund` entry, a payment, write-off or credit paid back on its own entry. The journal never names a customer (their details can be deleted
   on request), so the customer comes from the record.
3. **An undone payment stays where it was**, and its opposite counts on the day it was undone, as a payment below zero. So a closed period keeps its
   figures. Today's `loadAccounts` leaves undone records out, which is right for today and wrong for a past day.
4. **A bill still open** with part of it on an account is not in the books yet. It is left out, and shown as one line under the table: "On bills not
   closed yet". `/guest-credit` counts it in the balance, so the two pages differ by exactly that line.
5. **Merged customers** count as the one kept, in past periods too (`merged_into_id`). **Deleted customers** share one line, "Deleted customers".
6. **The whole business only.** An account is valid at every venue and 1050 is one account, so somebody with one venue gets 403, as on the finance
   pages.
7. **Rows**: everybody with an opening balance, a movement or a closing balance. Customers with none of the three are left out.
8. **Two checks on the page**: all openings against 1050 on the evening before, and all closings against 1050 on the last day.
9. **The statement** of one customer has the same days, every movement with its running balance and a link to the bill, and on paper the business's
   name and logo, the days, and what is not due, late and very late. It is printed or saved as a PDF, not e-mailed.

### 4.2 Decisions: supplier bills by age

1. **Age counts from the due date**, like "overdue" today, on the location's own day: not due, 1–30, 31–60, 61–90 and over 90 days late.
2. **On any day** ("As of", today by default): bills dated up to that day, less payments and credit notes booked up to that day. A credit note keeps no
   date of its own, so its journal entry gives it. A bill dated ahead is left out until its day, as in the books.
3. **By supplier**, one row each, opening to its bills with a link to each. Goods bills and typed bills alike.
4. **Against 2300** on the same day, the three figures from the Suppliers page: on bills, typed by hand, the account. `suppliersAgainstBooks` gets an "up
   to" day; it is not written a second time. Only for people who may see the books of all locations.
5. **Payments to suppliers**: a second tab with a range of days: day, supplier, bill, bank or cash, reference, amount, who. Credit notes are listed
   apart, because no money moved.
6. **One venue's manager** sees that venue's bills, and not the comparison with 2300.
7. Guest credit keeps its three groups (not due, 1–30, over 30): the hold rules and phase 8's screens use them.

### 4.3 Data model

**No new table and no new column.** One migration gives out the two permissions. If the live amount of bills asks for it, an index on
`payments (business_id, customer_id) where method = 'account'`; to be measured first.

New maths in `@tably/domain`: `ledgerOf(movements, from, to)` (opening, sums, closing) and `agingOf(bills, day)` (five groups). Both pure, both with
fast-check properties.

### 4.4 Journal entries

**None.** Both reports only read, and a test checks that opening them writes nothing. This is what they read, for one guest with $120.00 owed before
December 1:

| Day         | What                             | Entry already posted                          | Column   | Balance    |
| ----------- | -------------------------------- | --------------------------------------------- | -------- | ---------- |
|             | Opening                          |                                               |          | $120.00    |
| Dec 4       | Bill on the account              | Dr 1050 $54.44, Cr 4000 $50.00, Cr 2100 $4.44 | Charged  | $174.44    |
| Dec 9       | Part of that bill refunded to it | Dr 4000 $9.18, Dr 2100 $0.82, Cr 1050 $10.00  | Refunded | $164.44    |
| Dec 20      | Paid by bank                     | Dr 1100 $100.00, Cr 1050 $100.00              | Paid     | $64.44     |
| **Closing** |                                  |                                               |          | **$64.44** |

### 4.5 API and permissions

- `GET /businesses/:id/customer-ledger?from&to` and `GET /customers/:id/statement?from&to`: `reports:customer_ledger`, all locations.
- `GET /businesses/:id/supplier-aging?asOf&locationId` and `GET /businesses/:id/supplier-payments?from&to&locationId&supplierId`:
  `reports:supplier_aging`, plan feature `inventory`, by the member's scope.
- At most 366 days (`MAX_REPORT_DAYS`). The bookkeeper reads both without being able to change a customer or a bill; links to the customer or the bill
  show only for people who may open them.
- Both join `HQ_PAGES`, `REPORTS`, `plan-guard.test.ts` (suppliers) and `scope-sweep.test.ts`.

### 4.6 Relay and offline

Nothing changes on the Relay or the tablets. While a Relay is away or still sending, both reports may miss its latest bills; the customer ledger
then names those venues (`relaysBehind`), as the merge page does. Bills that arrive later count on their own day, or on the first open day
when their month is locked, marked "late, for December 3".

### 4.7 Screens

Mockups first: `customer-ledger` (`/reports/customer-ledger`), `customer-statement` (`/customers/:id/statement`), `supplier-aging`
(`/reports/supplier-aging`, tabs By age and Payments). Both reports are on the hub under Finance, with Export (CSV, Excel, PDF) and Print. Supplier bills by age can be
e-mailed on a schedule. The customer ledger cannot, like the customer list today: it holds guests' names.

### 4.8 Tests, written first

- Properties: for random movements, opening + movements = closing; the closing of one period is the opening of the next; the five groups add up
  to what is unpaid.
- The example above to the cent, over a month end, and for one bill shared by two customers' accounts.
- A payment undone in a later month: the first month keeps its figures, the later one shows it below zero.
- Merged and deleted customers; a bill still open; a late bill in a locked month; a guest in credit.
- Suppliers on a past day: a bill paid since is unpaid then; a credit note of the next day is not counted yet; a bill dated ahead; a bill due today
  is not late, also in the evening in the US.
- `money-agrees.test.ts` compares both reports with 1050 and 2300 after every random step, today and on a past day.
- Access: without the permission, one venue's manager, another organisation, no plan, and roles that hire people still can.
- Browser: choose days, open a statement, print it; open a supplier's bills by age.

### 4.9 Not included

E-mailing statements or sending them by themselves; interest on late bills; the ledger for one venue; choosing which bill a payment pays (the oldest goes
first, as today); suppliers' own statements; a payment of several bills at once.

**Publish:** Railway API and Vercel HQ. **Migration:** yes, permissions only. **New Relay version:** no. **Size: medium.**

## 5. Slice 2: cash flow statement, and balance transfer

**Goal.** One statement that explains, line by line, why there is more or less cash than at the start, and a form that moves balances from one or more
accounts to another. Done when opening cash + in − out = closing cash = the balance sheet, and a transfer balances and can be taken back.

### 5.1 Decisions: cash flow

1. **Direct method**: each line is the account on the other side of the cash, as the report asks.
2. **Cash** is 1000 Cash on hand, 1010 Card clearing, 1020 Cash in transit and 1100 Bank, plus asset accounts of the business's own that it marks as
   cash (a savings account). Card payments not yet paid out (1010) count as cash and **stand on a line of their own** in the opening and closing
   cash, apart from cash and bank (answer 6). The page can leave accounts out for one look.
3. **No guessing how an entry is divided.** Every entry balances, so its change in cash is exactly the sum of its other lines (credits less debits). Each
   line counts for its own account, and the statement adds up to the cent by itself.
4. **Moving cash is not cash flow.** A deposit or a card payout touches only cash accounts and cancels out; only the card fee shows.
5. **Guests' accounts are two lines**: "Put on guests' accounts" inside the money from sales (it lowers it: no cash came), and "Paid by guests".
   They are told apart by the entry's source.
6. **Three parts**: operating, investing, financing. Equity accounts are financing, everything else is operating, unless the business chooses
   otherwise for an account (a loan is financing, equipment investing). Slice 7 puts fixed assets under investing.
7. **"Cash in" and "Cash out"** at the top are the entries that raised and lowered cash, so they are what really came and went.
8. **By venue** too: an entry belongs to its venue. Entries without one show under all venues only, and the page says how much they are.
9. **Click a line** to see its entries, with the cash of each; click an entry to open it in the journal.
10. Marking an account changes past statements as well, never the books. Who changed it, and when, is kept.

### 5.2 Decisions: balance transfer

1. **It is a manual entry with a form in front of it** (source `manual`, saved as a request like the others). Change and Delete, by linked opposite
   entries, already work for it, and so do the journal page and the exports.
2. **Several accounts to one**: each by its whole balance or a typed part. The form shows both sides after the transfer before it is posted.
3. **Balance sheet accounts of one type only**: asset to asset, liability to liability, equity to equity. It cannot move profit. Moving a cost to
   another category is still a manual entry.
4. **Not from or to accounts that a record stands behind**, or the record and the books would differ: the system accounts (1010, 1020, 1050,
   1200–1220, 2200), and also 1000 (the drawer's count), 2100 (the sales tax report), 2300 (supplier bills) and 2410, 2420 (payroll).
   Deposits, payouts and payments keep their own forms.
5. **The balance is the one on the chosen day**, which is today by default, never ahead, never in a locked month. When the account holds less today, the form
   warns that it would end below zero.
6. **What you saw is what you move.** The balances shown go back with the form; when one changed meanwhile nothing posts (409 `BALANCES_CHANGED`) and the new
   ones are shown.
7. **For the whole business**, or for one venue with that venue's balances. An entry has one venue.
8. No second person is asked, like every manual entry since 2026-12-26. A reason is required.

### 5.3 Data model

| Table                                | Change                                                                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accounts`                           | `cash_flow`: `cash`, `operating`, `investing`, `financing`, or null = decided by the account's type. `cash` only on assets; the four built-in cash accounts are fixed |
| `account_changes` (new, insert-only) | which account, what was changed, before and after, who (membership id and name), when                                                                                 |
| `manual_entry_requests`              | `form`: null = typed as a journal entry, `transfer` = made by the form                                                                                                |

- The migration fills nothing in: null means "as decided by the type", so no existing row changes. It gives out the two permissions and enables RLS on
  the new table.
- A transfer's id comes from the form: 409 `TRANSFER_EXISTS` when the content differs.

### 5.4 Journal entries

**Cash flow posts nothing.** One week, with $500.00 of cash at the start:

| What happened                      | Entry already posted                                           | Change in cash | On the statement                                  |
| ---------------------------------- | -------------------------------------------------------------- | -------------- | ------------------------------------------------- |
| Bill paid in cash                  | Dr 1000 $108.88, Cr 4000 $100.00, Cr 2100 $8.88                | +$108.88       | Food sales +$100.00, sales tax +$8.88             |
| Bill part cash, part on an account | Dr 1000 $60.00, Dr 1050 $48.88, Cr 4000 $100.00, Cr 2100 $8.88 | +$60.00        | +$100.00, +$8.88, put on guests' accounts −$48.88 |
| That guest pays by bank            | Dr 1100 $48.88, Cr 1050 $48.88                                 | +$48.88        | Paid by guests +$48.88                            |
| A supplier bill paid               | Dr 2300 $30.00, Cr 1100 $30.00                                 | −$30.00        | Accounts payable −$30.00                          |
| Card payout with a fee             | Dr 1100 $97.10, Dr 6400 $2.90, Cr 1010 $100.00                 | −$2.90         | Card fees −$2.90                                  |
| Cash taken to the bank             | Dr 1100 $200.00, Cr 1020 $200.00                               | $0.00          | Not shown                                         |
| The owner puts money in            | Dr 1100 $1,000.00, Cr 3000 $1,000.00                           | +$1,000.00     | Owner's equity +$1,000.00 (financing)             |

Operating +$184.86, financing +$1,000.00. Opening $500.00 + in $1,217.76 − out $32.90 = closing **$1,684.86**.

**A transfer posts one entry**, one line per account moved and one for the destination:

| Transfer                                           | Entry                                                      |
| -------------------------------------------------- | ---------------------------------------------------------- |
| Savings $500.00 and Petty cash $200.00 to the bank | Dr 1100 $700.00, Cr Savings $500.00, Cr Petty cash $200.00 |
| Opening Balance Equity $8,000.00 to Owner's equity | Dr 3900 $8,000.00, Cr 3000 $8,000.00                       |

An account on its unusual side (an overdrawn bank) moves the other way round. When the accounts chosen cancel out there is nothing to move (400
`NOTHING_TO_MOVE`). A person dated it, so it does not join `POSTS_LATE`.

### 5.5 API and permissions

- `GET /businesses/:id/cash-flow?from&to&locationId&without` and `GET /businesses/:id/cash-flow/entries` (one line's entries): `finance:cash_flow`, all
  locations.
- `PATCH /accounts/:id` also takes `cashFlow` (`finance:manage`, as today for accounts).
- `GET /businesses/:id/transfer-balances?asOf&locationId` and `POST /businesses/:id/transfers`: `finance:transfer`, all locations. Taking one back is
  `finance:edit_posted` or `finance:delete_posted`, as for every manual entry.
- Both permissions need `finance:view` (`PERMISSION_NEEDS`).

### 5.6 Relay and offline

Nothing. Both are HQ pages. A Relay's sales count once they arrive; a late one in a locked month counts on the first open day, so a locked month's statement
does not change.

### 5.7 Screens

Mockups first: `cash-flow` (`/finance/cash-flow`: opening, three parts, closing, check against the balance sheet, Export and Print), `cash-flow-line` (its
entries), `balance-transfer` (`/finance/transfer`: accounts with balances, amounts, destination, preview), and a "Cash flow" field on an account in
`/finance/accounts`. A transfer is marked "Balance transfer" in the journal.

### 5.8 Tests, written first

- Property: for random balanced entries over random accounts, opening + in − out = closing, the lines add up to the change in cash, and closing equals
  the balance sheet's cash accounts; for all venues, and for each venue plus "no venue".
- The week above to the cent; reversed entries; a drawer that is over or short; an expense from the drawer; tips paid out; payroll; a bill refunded partly
  to an account.
- An account marked as cash: past statements change, the journal, trial balance and balance sheet do not.
- Transfer: whole and part balances, several accounts, unusual sides, accounts that cancel out; every refused account; another type; a locked month; a day
  ahead; a balance changed meanwhile; the same form sent twice, also at the same moment, posts once.
- A transfer changed and deleted: every account is as before, and the first entry is untouched.
- The hourly checks of 1050, 2300 and stock stay clean after random transfers (`money-agrees.test.ts`).
- Access as in slice 1. Browser: open a line's entries; a transfer from preview to journal, then Delete.

### 5.9 Not included

The indirect method (starting from profit); a forecast; last year beside this year; transfers that repeat by themselves; transfers between businesses; costs
and revenue in a transfer; new bank accounts in deposits and payouts (these still go to 1100).

**Publish:** Railway API and Vercel HQ. **Migration:** yes, small; nothing existing changes. **New Relay version:** no. **Size: medium.**

## 6. Slice 3: write-off register, and kitchen reprint audit

Status: **built 2026-12-28**; Relay 0.1.10 is prepared and not released. Its questions are answered (§13, 8 to 11).

**Goal.** One list of every debt given up: who asked, who agreed, for whom, how much and why. One line for every kitchen ticket printed again: who, on which
tablet, for which order, which items, when and why. Done when the register adds up to what write-offs put on account 6600, nobody agrees to their own request
while somebody else could, and no ticket is printed again without a line.

### 6.1 Decisions: write-offs

1. **Two steps.** Somebody with `customers:manage` asks, with an amount and a reason. Somebody else with `customers:write_off` agrees or says no. Asking posts nothing
   and changes no balance; **only the yes posts**, dated the day it was given.
2. **Nobody agrees to their own**: the same person counts, also under a second membership (the rule for timesheets and leave).
3. **A lone owner may** (answer 3), and only then: no other person who can sign in to HQ has `customers:write_off` for all locations. The API works it out at the
   moment of the yes, not the form. The form then asks and agrees in one step and says so first; the register marks it **"Own approval"**. With a second owner there
   is no way around waiting for them.
4. **What was asked is what is agreed.** Amount and reason of a request never change; for another amount, take it back and ask again. One request waits per customer.
5. **The debt is looked at again at the yes.** When the guest paid meanwhile and owes less than the amount asked for, nothing posts (409 `MORE_THAN_OWED`) and the page
   shows what is owed now. The request keeps waiting.
6. A request can be **turned down** (a reason is required) or **taken back** by whoever asked. Both stay on the list and post nothing. A request does not run out.
7. **Undoing** a write-off needs one person (answer 10), as today: `customers:write_off`, with a reason, by the opposite entry. The debt comes back, so nothing is lost by it. The
   register shows who undid it, when and why.
8. **Merged customers**: a waiting request goes on for the one kept. **Deleted customers** show as "Deleted customer"; deleting one takes a waiting request back.
9. **Write-offs from before** stay as they are and show "No second person". Nothing is written into them.
10. **Days as in the books**, like the customer ledger: a write-off counts on its entry's day, its undoing below zero on the day it was undone. So a closed period keeps
    its figures and the register equals the "Written off" column of the customer ledger.
11. **Against 6600**: write-offs in the register, typed by hand, the account; three figures, as suppliers have for 2300. 6600 is an ordinary expense account, so entries typed
    by hand stay allowed and are shown apart.
12. **The whole business only**, like the customer ledger: a debt is owed to the business, not to a venue.

### 6.2 Decisions: kitchen reprints

1. **Print again at the till**: tap an item that was sent, then "Print again". It prints that item's whole ticket (one station, one send), on every printer of that
   station. Items voided since are left out; when all are, there is nothing to print (409 `NOTHING_TO_PRINT`).
2. **Everybody who takes orders may** (`pos:use`), without a manager's PIN (answer 8), and **a reason is required**: Ticket lost, Cannot be read, Printer problem, Kitchen asked, or
   typed. Who, when and why are on the list in HQ and in one line on the paper itself.
3. **The paper says what it is**, in large letters above everything else, because the two cases are opposite for the cook:
   - the ticket had printed: **"REPRINT, do not make twice"**;
   - it had not printed (the printer was off for 15 minutes): **"PRINTED LATE, was not printed before"**. Marked as a reprint, the food might never be made.
4. **A ticket still waiting for its printer is not printed again** (409 `STILL_WAITING`): it comes out by itself when the printer is back. Otherwise two would come out.
5. **"Print again" on the venue PC** does the same for tickets that did not print: "PRINTED LATE" on the paper and one line per ticket, with the manager signed in on the
   console and the reason "Did not print". Receipts and test pages printed again are not listed.
6. **The record and the print job are one transaction** on the Relay, so neither exists without the other. The event goes up like every other and waits while the
   internet is down. The same tap sent twice prints once (command ids).
7. **The record is its own**: order number, table, station, items with quantities, staff, tablet, time, reason. No item notes and no guest name, so nothing has to be cleared
   after 90 days. It has no foreign key to the order, which may be in quarantine.
8. The kitchen display, the order and the ticket's times do not change.
9. **Only where a Relay prints.** A venue without one has no kitchen printer: the till shows no button, and the page says why the list is empty. A tablet cut off from its
   Relay cannot print.

### 6.3 Data model

| Table                                 | Change                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `write_off_requests` (new)            | `org_id`, `business_id`, `customer_id`, `amount_minor`, `reason`, `owed_minor` (owed when asked), `status` (`waiting` → `approved` / `rejected` / `withdrawn`, once), who asked (user, membership, name, when), who decided (the same), `decision_note`, `own_approval`. One waiting per customer (partial unique index) |
| `guest_credit_entries`                | `undone_by_membership_id`, empty for what exists: today only the name is kept                                                                                                                                                                                                                                            |
| `kitchen_reprints` (new, insert-only) | `org_id`, `location_id`, `order_id`, `ticket_id`, order number, table, station, `items` (name and quantity), `had_not_printed`, `source` (`till` / `console`), reason, membership and name, tablet, `printed_at`, trading day                                                                                            |
| `print_jobs` on the Relay (SQLite)    | Nothing. The mark is put before the ticket's bytes                                                                                                                                                                                                                                                                       |

- The yes writes the write-off with **the request's own id**, so one request can never post twice.
- Rules in the database: RLS on both tables, no DELETE, only the decision of a waiting request may be filled in, and a yes by the person who asked must carry
  `own_approval`.
- `printed_at` is when the paper was asked for on the Relay; the page calls it "Time".
- **Migration:** both tables, the column and the two permissions. No existing row changes except the permissions of roles.

### 6.4 Journal entries

Asking, turning down, taking back, both pages and every reprint **post nothing**; a test counts the entries before and after. The yes posts the entry of today, for
the business and no venue. Lena Ortiz owes $40.00:

| Day    | What                               | Entry                          | She owes | On 6600 |
| ------ | ---------------------------------- | ------------------------------ | -------- | ------- |
| Dec 20 | Ana Costa asks to write off $40.00 | None                           | $40.00   | $0.00   |
| Dec 22 | Alex Morgan agrees                 | Dr 6600 $40.00, Cr 1050 $40.00 | $0.00    | $40.00  |
| Dec 27 | Undone: she came to pay            | Dr 1050 $40.00, Cr 6600 $40.00 | $40.00   | $0.00   |

A person gives the yes, so it does not join `POSTS_LATE`: in a locked month it is refused (409 `PERIOD_LOCKED`), as today.

### 6.5 API and permissions

- `POST /customers/:id/credit/write-offs` (the route of today) now **asks**: `customers:manage`, own venue is enough, as for payments. With `own: true` it asks and
  agrees in one step, for a lone owner only (403 `SECOND_PERSON_NEEDED` otherwise). It answers the status. The same id again answers the first result.
- `POST /write-off-requests/:id/approve` and `/reject` (with a reason): `customers:write_off`, all locations; 403 `OWN_REQUEST`, 409 `ALREADY_DECIDED`.
  `POST /write-off-requests/:id/withdraw`: whoever asked.
- `GET /businesses/:id/write-offs?from&to`: `reports:write_offs`, all locations. `GET /businesses/:id/kitchen-reprints?from&to&locationId`: `reports:kitchen_reprints`, by
  the member's scope. Both at most 366 days.
- On the Relay: `POST /orders/:id/tickets/:ticketId/reprint` (`pos:use`; reason), and the event `ticket.reprinted`.
- `GET /me/nav-counts` gets `writeOffsWaiting`, for people who may agree.
- **Who gets the pages** (migration). `reports:write_offs`: Owner, Bookkeeper, own roles with `customers:write_off`, and own roles that may hire a Bookkeeper.
  `reports:kitchen_reprints`: Owner, Manager, own roles with `orders:void` (whoever may hire a Manager has it).
- A manager who asks sees the answer on the customer's page. They do not need the register for it.

### 6.6 Relay and offline

- **A new Relay version, 0.1.10**, one release with the table orders prepared as 0.1.9 (answer 11), built with the slice and released only when the owner says so. Until a venue has it, its till has no "Print again" and its reprints are not listed; the page names those venues. Everything else works.
- **The API goes first.** A cloud that does not know `ticket.reprinted` yet sets it aside (`/devices/sync`); it can be replayed after the update and holds nothing back.
- Write-offs are HQ only. While a Relay is away or sending, the guest may owe more or less than shown: the page where somebody agrees names those venues, as the merge page does.

### 6.7 Screens

Mockups in `docs/design/12 phase 9/`:

| Image                   | Screen                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `write-off-register`    | `/reports/write-offs` (Reports › Finance): what waits with Agree and Turn down, the list, the comparison with 6600; Export, Print |
| `write-off-ask`         | `/customers/:id`: the dialog that asks                                                                                            |
| `write-off-waiting`     | The customer's page while a request waits: who asked, and Take it back for them                                                   |
| `write-off-decide`      | The dialog that agrees: what is owed now, what will post                                                                          |
| `write-off-own`         | The same dialog for a lone owner: one step, with the warning                                                                      |
| `kitchen-reprints`      | `/reports/operations/reprints` (Reports › Operations): by person, and every ticket; Export, Print                                 |
| `terminal-print-again`  | The till: a sent item's ticket, its items and the reason                                                                          |
| `kitchen-reprint-paper` | The two papers, beside the first ticket                                                                                           |

The register is not e-mailed, because it holds guests' names. Kitchen reprints can be, on a schedule. On the venue PC the button stays as it is.

### 6.8 Tests, written first

- **Money.** The example above to the cent. After every random step in `money-agrees.test.ts` (which now asks, agrees, turns down, takes back and undoes), the register equals the
  write-off entries on 6600 and the customer ledger's "Written off", today and on a past day; 1050 stays right.
- **Two people.** The one who asked cannot agree, also under another membership; two owners cannot get past each other; a lone owner can and is marked; a second
  owner added a moment before ends it; one who was deactivated, or has one venue only, does not count as a second person.
- **Once.** The same request sent twice; agreed twice, also at the same moment; agreed and turned down at the same moment: one entry or none.
- The guest pays in between; the customer is merged or deleted while a request waits; a locked month; a write-off from before; one undone in a later month.
- **Reprints**, with the real Relay and the fake printer: the mark for each case; voided items left out; still waiting; every printer of the station; a repeated tap; offline and then
  one row in the cloud; an older cloud that sets the event aside, then replay; a Relay restarted between print and sync.
- **Nothing posts** when a report is opened or a ticket printed again.
- **Access** as in the slices before, plus: the database refuses an own yes without its mark, any change to a decided request and any change to a reprint.
- **Versions**: 0.1.10 is newer than 0.1.9 wherever a Relay's version is compared.
- Browser: a manager asks, an owner agrees, the register shows both; the till prints a ticket again and HQ lists it.

### 6.9 Not included

Writing off a supplier's debt or a drawer difference; an amount under which nobody has to agree; e-mails about waiting requests; a second person for undoing a write-off or for paying
credit back; printing again from HQ or the kitchen display; tickets of bills already closed; receipts printed again; a sign-off on reprints.

### 6.10 Risks

- **It takes a right away.** Today an owner writes off alone; with two owners each needs the other. That is the point of the rule, and the only thing people will notice at once.
- **During publishing**, between the new API and the new HQ, the old form still says "Write off" but only asks. Nothing is lost: the request waits in the register.
- A person with a second login under another name can agree to their own. Tably cannot see that; the register shows both names.

**Publish:** Railway API and Vercel HQ. Not the Vercel terminal: "Print again" only shows at a Relay venue, whose till comes with the Relay. **Migration:** yes; nothing existing
changes but permissions. **New Relay version:** yes, for reprints; the register works without it. **Size: medium.**

## 7. Slice 4: invoices and quotations

Status: **4a (invoices) built 2026-12-28; 4b (quotations) built 2026-12-29.** Questions 12 to 18 are answered (§13).

**Goal.** Invoices with a number, a due day and payments, and priced offers a customer accepts online. Done when every invoice is in the books, the customer ledger, the sales and
the sales tax report with the same amounts, nothing counts twice, and a quotation books nothing.

**Split it: invoices first (4a), quotations after (4b).** Two commits, each published by itself.

- 4a is where the money is. It changes every report that counts sales, so it is better checked and used alone for a while.
- 4b only makes drafts, so it cannot exist without 4a. It adds a public page and publishes the storefront; 4a needs neither.
- After 4a invoices are complete: typed in HQ, sent as a PDF. Nothing half-built is left if 4b waits.

### 7.1 Decisions: invoices (4a)

1. **Two kinds, or sales would count twice.**
   - **For bills already on the customer's account**: a document only. The till posted sale and tax, so it posts nothing and changes no balance. It lists the chosen bills with their tax. A
     bill is on one such invoice at a time.
   - **For work outside the till** (catering, room hire): typed lines. Issuing posts the sale.
2. **Food the kitchen makes goes through the till when it can**: a takeaway bill put on the customer's account, then an invoice for that bill. Then the kitchen gets its ticket and stock goes down. A
   typed invoice **takes no stock**; the form says so.
3. **Draft, issued.** A draft has no number, posts nothing and can be changed or discarded. Issuing takes the next number and posts, in one transaction. **An issued invoice never
   changes**; a credit note corrects it.
4. **Numbers without gaps**, per business: `INV-000001`, credit notes `CN-000001`. A number is taken at issuing and given back if that fails. The first number can be chosen once, before the
   first invoice, to go on from an older series.
5. **Same customers, same account 1050**, same payments, limit and hold as guest credit. A customer needs an open account. Payments go to the oldest due first, over bills and invoices together, so
   "Paid" on an invoice is worked out, never stored.
6. **Over the limit or on hold**: only somebody with `customers:manage` issues it, after a warning (the rule of the till).
7. **Dates.** The invoice day is the day of the sale: today or earlier, never ahead, never in a locked month (409 `PERIOD_LOCKED`). The due day comes from the account's days and can be changed on
   the draft. An invoice before the event would count the sale too early: keep it a draft until then.
8. **A venue is required** (not the head office): sales and sales tax are reported by venue.
9. **Lines** as on supplier bills: text, account, quantity, price, discount, tax rate. The rate is one of the business's own; tax is added on top, per line, half a cent to the even one, so lines add up to the
   total. A discount is an agreed price: revenue is booked after it, and 4900 stays what it is, discounts at the till.
10. **Its own revenue account, 4020 Catering and invoices**, proposed on each line. Any other revenue account of the business can be chosen, never 4900.
11. **No tax for an exempt customer** (a school, a reseller): marked on the customer with the reason and certificate number, printed on the invoice. The tax report shows these sales on a line of their own.
12. **Credit note**: chosen lines and quantities or everything left, with a reason, dated its own day. It never gives back more than was invoiced; the last one gives back exactly what is left. An
    invoice already paid leaves the customer in credit, which "Pay back" returns.
13. **A credit note is not a way around the two people of a write-off.** It makes a debt disappear too, so it has its own permission, `invoices:credit`, owners only. The reason choices are Wrong
    price, Not delivered, Agreed afterwards, or typed. For "they will not pay" the dialog points to Write off.
14. **Bills on a document**: a refund at the till later does not change the document; its page shows what is still owed. A document may be withdrawn with a reason. Its number stays used and it is marked.
15. **What is printed is kept**: names, addresses, tax numbers and lines are copied at issuing, so a new address changes no old invoice. The PDF is made from that copy each time.
16. **Deleting a customer** (409 `STILL_OWED` as today): drafts are discarded; **issued invoices keep the name and address they were issued with**, because the business must be able to show them. The delete
    dialog says so first. E-mail addresses they were sent to are removed.
17. **Sending**: "Send by e-mail" (the PDF attached) or download. Who, when and to which address is kept. Issuing never sends by itself. Without a mail service HQ says that nothing is sent.
18. **How to pay** is a text in the settings (the business's bank details), printed on each invoice. Changed payment details are how invoice fraud works, so only owners change it, and who, when,
    before and after are kept.

### 7.2 Decisions: quotations (4b)

1. **A quotation books nothing**: no entry, no debt, no sale, no stock. Its lines are worked out by the same function as an invoice's.
2. Numbered `QUO-000001` when first sent, with a last day (30 days ahead unless changed). It keeps its prices until that day ends for the business.
3. **The customer answers on a secret link** (`<storefront site>/q/<token>`): sees it, types their name, says yes or no (a reason is optional). The time and the name are kept. The link works without a
   published storefront. No account, no payment, no signature.
4. **A yes makes a draft invoice, once** (answer 5). The sidebar counts yeses with a draft nobody has issued. A person looks at the draft, sets the day and issues it.
5. **A sent quotation is not changed.** "Change" makes a new version with a new link; the old link then says that there is a newer one. A yes names the version it was given to.
6. States: draft, sent, accepted, declined, ended (worked out from the day, no job), withdrawn. Staff can record a yes given by phone, marked as recorded by them.
7. **The link is a secret** like a status link: only its hash is stored, it never reaches a log, the page is not cached, sends no address on (`no-referrer`) and is not indexed.

### 7.3 Data model

**4a**

| Table                                                | Change                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoices` (new)                                     | `org_id`, `business_id`, `location_id`, `customer_id`, `kind` (`sale` / `bills`), `status` (`draft` → `issued` / `discarded`; `issued` → `withdrawn` for bills only), `number`, days, their order number, note, totals, exemption, the copied names and addresses, `version`, who made, issued and withdrew it |
| `invoice_lines` (new)                                | Text, `account_id`, `qty_milli`, `unit_price_minor`, discount, `tax_rate_ppm`, net, tax, total. Changed only while the invoice is a draft                                                                                                                                                                      |
| `invoice_bills` (new)                                | `order_id`, what of it is on the account, net and tax per rate as at issuing. One live document per bill (partial unique index)                                                                                                                                                                                |
| `credit_notes`, `credit_note_lines` (new)            | Insert-only: the invoice, number, day, reason, who; per line the quantity, net and tax given back                                                                                                                                                                                                              |
| `invoice_settings`, `invoice_settings_changes` (new) | Per business: how to pay, default due days and account, last numbers given. The changes are insert-only                                                                                                                                                                                                        |
| `invoice_mails` (new)                                | Which document, to whom, who sent it, `sending` → `sent` / `failed`                                                                                                                                                                                                                                            |
| `customers`                                          | Billing address, tax number, exemption (reason, certificate). Emptied with the other details; `customers_erased_check` grows with them                                                                                                                                                                         |

**4b**: `quotations`, `quotation_versions` (lines, prices, last day, token hash; insert-only once sent) and `quotation_answers` (insert-only, one per version); `invoices.quotation_id`.

- Database rules: RLS on all; no DELETE of anything issued; triggers keep an issued invoice and its lines fixed, check that lines add up to the total, that credit notes stay within the invoice, and
  that a number is given once.
- The number comes from the settings row, locked **last** in the transaction, so two people issuing at once queue for a moment and no number is lost.
- **Migrations**: the tables, the columns, account 4020 (skipped where the code is used; the settings then have no default account until one is chosen), the permissions. No existing entry, bill or balance
  changes.

### 7.4 Journal entries

Bright Dental owes nothing. 40 lunch boxes at $18.00 with 8.875% tax, and a room for $250.00 without tax:

| Day    | What                                       | Entry                                              | They owe  |
| ------ | ------------------------------------------ | -------------------------------------------------- | --------- |
| Jan 5  | Quotation sent, accepted; draft made       | None                                               | $0.00     |
| Jan 14 | `INV-000001` issued                        | Dr 1050 $1,033.90, Cr 4020 $970.00, Cr 2100 $63.90 | $1,033.90 |
| Jan 15 | `CN-000001`: 5 boxes were not delivered    | Dr 4020 $90.00, Dr 2100 $7.99, Cr 1050 $97.99      | $935.91   |
| Jan 28 | Paid by bank                               | Dr 1100 $935.91, Cr 1050 $935.91                   | $0.00     |
| Jan 31 | `INV-000002` for three bills on an account | None: the till posted them                         | No change |

Sources `invoice` and `credit_note`, ids those of the records. The customer's name is in neither. A person dates both, so they do not join `POSTS_LATE`.

### 7.5 What must know about invoices

Today "sales" means entries of the till (`order`, `refund`). Invoices are a third and fourth source. Each of these is changed and tested in 4a, or it would report a difference:

| Where                                                   | What changes                                                                                                                                                    |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sales summary, dashboard, rollups, sections             | A channel of its own, **Invoices**, in net, tax and total, so sales equal the profit and loss. The average bill, covers, hours, items and staff stay the till's |
| Hourly check of sales (`ledgerSales`, `reconcileSales`) | Reads all four sources                                                                                                                                          |
| Sales tax report                                        | Invoices and credit notes by venue and rate, exempt sales apart; still compared with 2100                                                                       |
| Customer ledger, statement, guest credit, due and hold  | `creditMovements` and `loadAccounts` get invoices and credit notes; compared with 1050 as before                                                                |
| Payments list                                           | Compares itself with the till's part of the sales                                                                                                               |
| Cash flow                                               | Counts as "Put on guests' accounts", like a bill                                                                                                                |
| Labour report                                           | Net sales include invoices, because those hours were worked                                                                                                     |
| Inventory report (food cost %)                          | Leaves invoices out: they take no stock, and food cost would look too good                                                                                      |
| Merge, delete, segments                                 | A merge brings invoices along; visits and spending in segments stay the till's, and say so                                                                      |
| Journal, exports for the accountant, search             | A name and a link for both sources                                                                                                                              |

### 7.6 API and permissions

| Permission          | What                                    | By default                 | Own roles that get it                                 |
| ------------------- | --------------------------------------- | -------------------------- | ----------------------------------------------------- |
| `invoices:view`     | The list, an invoice, its PDF           | Owner, Manager, Bookkeeper | with `invoices:manage`, and who may hire a Bookkeeper |
| `invoices:manage`   | Draft, issue, send, withdraw a document | Owner, Manager             | with `customers:manage`                               |
| `invoices:credit`   | Credit notes                            | Owner                      | with `customers:write_off`                            |
| `quotations:manage` | Quotations (4b)                         | Owner, Manager             | with `customers:manage`                               |

- A manager of one venue sees and makes that venue's. How to pay and the first number are `business:manage`.
- `GET|POST /businesses/:id/invoices`, `GET|PUT /invoices/:id`, `POST /invoices/:id/issue|discard|withdraw|send|credit-notes`, `GET /invoices/:id/pdf`, `GET|PUT /businesses/:id/invoice-settings`,
  `GET /customers/:id/uninvoiced-bills`.
- Form-made ids everywhere; the same again answers the first result, other content is 409. Issuing sends the draft's version (409 `INVOICE_CHANGED`).
- 4b: `GET|POST /businesses/:id/quotations`, `POST /quotations/:id/send|withdraw|answer`; public `POST /public/quotations/view` and `/answer` with the token **in the body**, its own `SECURITY DEFINER` function (ids
  only), limits per address and per link, one 404 for unknown, withdrawn and not in service.
- Not tied to a plan, like customers and guest credit. An organisation that is read-only keeps its invoices to read and download.

### 7.7 Relay and offline

**No new Relay version.** Invoices are HQ only. The balance a Relay gets already comes from `loadAccounts`, so an invoice counts towards the limit at the till by itself. An older Relay's report or
till is not touched: X and Z reports are the drawer's. Paying an invoice in cash works today: "Take a debt" at the till.

### 7.8 Screens

Mockups in `docs/design/12 phase 9/`:

| Image              | Part | Screen                                                                               |
| ------------------ | ---- | ------------------------------------------------------------------------------------ |
| `invoices`         | 4a   | `/invoices` (Customers › Invoices): draft, waiting, late, paid; Export, Print        |
| `invoice-new`      | 4a   | `/invoices/new`: typed lines, exempt or not, totals, what the customer owes after it |
| `invoice-bills`    | 4a   | The same for bills already on the account                                            |
| `invoice-issue`    | 4a   | The dialog before issuing: number, day, what posts, the limit                        |
| `invoice`          | 4a   | `/invoices/:id`: issued, with its credit note, payments and e-mails                  |
| `invoice-credit`   | 4a   | The credit note dialog                                                               |
| `invoice-paper`    | 4a   | The PDF                                                                              |
| `invoice-settings` | 4a   | `/settings/invoices`: how to pay, terms, numbers, who changed what                   |
| `sales-invoices`   | 4a   | Sales summary with the Invoices channel                                              |
| `quotations`       | 4b   | `/quotations` (Customers › Quotations)                                               |
| `quotation-guest`  | 4b   | What the customer sees on their phone, and the answer                                |
| `quotation-yes`    | 4b   | `/quotations/:id` after a yes: who, when, and the draft invoice                      |

### 7.9 Tests, written first

- **Money (4a).** The example to the cent. `money-agrees.test.ts` also drafts, issues, credits, pays and withdraws at random and compares after every step: 1050, 2100 and revenue with the ledger, the
  sales summary, the sales tax report, the cash flow, the customer ledger, today and on a past day.
- **Nothing twice.** An invoice for bills posts nothing and changes no balance or sale; a bill cannot be on two live documents, also at the same moment; a bill refunded or a customer merged afterwards.
- **Numbers.** Fifty issued at the same time, some failing: no gap, no double. Issued twice by the same form or by two people: once.
- **Credit notes.** Random parts in random order never exceed the invoice and end at exactly zero; two at the same moment; after payment; in a later month.
- **Who.** A manager cannot make a credit note; a bookkeeper only reads; another venue, another organisation, a member without permission; a role never gives what it lacks.
- Issued documents cannot be changed in the database; a locked month; over the limit; an exempt customer; a deleted customer; a role migration replayed on existing roles.
- **Quotations (4b).** A quotation changes no figure anywhere; yes twice and yes and no at the same moment give one answer and one draft; an old version, an ended day in the business's time zone, a
  withdrawn one; no token in any log; no caching; the public answer holds only listed fields.
- Browser: type, issue, download, pay, credit (4a); send, accept on a phone, issue the draft (4b).

### 7.10 Not included

Deposits and part payments before the event; paying online; repeating invoices; reminders by themselves; invoices from the till; stock taken by an invoice; the customer's signature; several currencies or
languages; state e-invoicing.

### 7.11 Risks

- **Revenue from outside the till** is the largest: one report missed in §7.5 shows a difference. The random test over all of them is written first.
- **Sales tax follows the place of delivery in many states.** Tably offers the business's own rates and does not work the place out. The form says: ask your accountant.
- **Food made for a typed invoice** shows as a difference at the next stock count, because nothing took it. Decision 2 avoids it.
- A large invoice uses up the customer's limit at the till. The form shows what is left before issuing.
- 4b: whoever has the link can answer. The answer only makes a draft, and a person issues it.

**Publish.** 4a: Railway API and Vercel HQ. 4b: Railway API, Vercel HQ and Vercel storefront. **Migration:** yes, one set each. **New Relay version:** no. **Size:** 4a large, 4b medium.

### 7.12 Quotations in full (4b)

Written on 2026-12-29, before building. It fills in §7.2. Where §7 was open, the recommendation was taken; those points are marked **(recommended)** and are listed for the owner in the progress report.

1. **For whom.** Any customer of the business, also without a guest credit account **(recommended)**: many quotations go to somebody new. The draft invoice after a yes is made all the same; issuing it asks for the account, as today.
2. **What it says.** What it is for ("Team lunch"), lines as on an invoice, an optional note, and the last day chosen when sending: 30 days ahead unless changed, at most a year.
3. **Sending** gives the first version its number and its secret link, with the prices as saved. The link can be copied (for WhatsApp and the like), or e-mailed with the PDF where e-mail is set up. A mail that fails changes nothing:
   the quotation is sent, and the mail can be sent again. HQ shows the link again to whoever may change quotations; it is worked out from the server's key and never stored.
4. **Change** makes the next version as a draft. Until that one is sent the old link goes on working; a yes to it wins, and the unsent draft is dropped. After sending it, the old link shows only that there is a newer version. The customer
   and the venue stay the same. Possible while it waits, after a no, and after its last day; not after a yes or a withdrawal **(recommended)**.
5. **The answer.** One per version, kept for good: yes or no, the name typed, the time, a reason with a no. The same answer sent twice counts once; a different one is refused. After the last day nobody can answer on the link. Staff can
   record a yes or a no "by phone", with the name of whoever said it, also after the last day **(recommended)**, because staff decide then.
6. **A yes makes the draft invoice** in the same transaction, with the accepted lines, prices and tax rates, and "Quotation QUO-000008" as its note. One per quotation (unique in the database). Issuing, changing or throwing it away is as for any
   draft. When a tax rate changed since, the draft says so before issuing **(recommended)**: the tax of a sale is that of its day, and a person decides.
7. **Withdrawing** needs a reason and turns the link off: it then answers like an unknown one.
8. **A deleted customer.** Waiting quotations are withdrawn and drafts thrown away; the names on the paper, notes, e-mail addresses and the name and words of the answer go. Numbers, lines and amounts stay. An invoice keeps what it printed.
9. **Counting.** The sidebar counts quotations with a yes whose draft nobody has issued or thrown away.

**Tables.** `quotations` (customer, venue, number, `status` draft / sent / withdrawn / discarded, who and when), `quotation_versions` (number of the version, for what, note, totals, last day, `token_hash`, `printed`, who sent it; it changes only until it is
sent), `quotation_lines` (as `invoice_lines`), `quotation_answers` (insert-only, one per version, one yes per quotation), `quotation_mails` (as `invoice_mails`), `invoices.quotation_id` (unique), `invoice_settings.last_quotation_no`. How it stands
(waiting, accepted, declined, ended) is worked out from the last version sent.

**API.** `GET|POST /businesses/:id/quotations`, `GET /businesses/:id/quotation-options`, `GET|PUT /quotations/:id`, `POST /quotations/:id/send|mail|withdraw|discard|answer` (PUT after sending makes the next version), `GET /quotations/:id/pdf`; all `quotations:manage`, by scope.
Public: `POST /public/quotations/view` and `/answer`, token in the body, 240 and 20 a minute per address and 10 answers per 10 minutes per link, `no-store`, listed fields only: no ids, no account names, no e-mail address. Unknown, withdrawn and
read-only organisations get one and the same 404.

**Journal entries.** None, ever.

**Screens.** The three mockups, plus `quotation-new` and `quotation-send`. The PDF is the invoice's with other words.

**Tests, written first**: §7.9, and: a tax rate changed between the yes and the invoice; two yeses to two versions at the same moment; a yes while its draft is changed; a customer merged or deleted; numbers under parallel sending; every role.

**Not included.** Accepting part of a quotation, a signature, reminders, copying an old one, an e-mail to staff after an answer (the sidebar counts it), export of the list.

**Publish.** Railway API, then Vercel HQ and Vercel storefront. **Migrations:** 0156 and 0157. **New Relay version:** no.

## 8. Slice 5: second currency on printed bills

Status: **built 2026-12-29**; it is part of Relay 0.1.11, prepared and not released.

**Goal.** The bill shows the total in dollars and in one second currency. The books do not change.

**Done when** a bill printed today, and printed again next week after the rate changed, shows the same second amount, on the Relay's printer and from the browser, with
and without the internet, and no payment, report, drawer or journal entry has changed by a cent.

### 8.1 Decisions

1. **Print only.** One line under the total: "about SOS 58,500 (rate 571.5)". On receipts from the Relay's printer and the browser, and on the receipt on the till's screen.
   Never on a payment, a drawer, a report, an invoice, a quotation, the storefront or an entry. No till takes it as payment.
2. **The Somali shilling (SOS)**, the only one offered, and **off** for every business until somebody turns it on. Written as letters: receipt printers and the PDF font do not
   have every sign.
3. **The rate is typed by hand**: shillings for one dollar, up to three decimals. Every rate is kept with who and when; none is ever changed.
4. **A bill keeps the rate it was first printed with** (answers 2 and 21). It is saved with the bill at the first Print, before the paper comes out. Looking at a receipt on the screen
   saves nothing: until the first print it shows today's rate.
5. **The amount follows the bill**: rate × total, so a bill whose total changes after its first print (an item added) shows the new total at the kept rate.
6. **Rounded** to what people pay with: 1, 10, 50, 100, 500, 1,000 or 5,000 shillings, half to even. It starts at 100 **(recommended)**. The rounding is kept with the rate, so an old bill
   does not change with it either.
7. **Turned off later, a bill printed before keeps its line** **(recommended)**: a copy must look like the first paper. A bill first printed while it was off gets a rate only if it is printed again
   after it was turned on **(recommended)**.
8. **A total of $0.00 has no second line.**
9. **Who**: `currency:rate` types the rate (Owner and Manager, also a manager of one venue: the rate is one per business and somebody has to type it each day) **(recommended)**. Turning it on or off
   and the rounding need `business:manage`. There is no rate per venue.
10. **A slip of the finger**: a rate 20% or more away from the last one is asked about again (409 `RATE_JUMP`) and saved only when the person says it is right **(recommended)**.
11. **An old rate**: after 24 hours HQ says so on the page and counts it in the sidebar for people who may type it. Typing the same rate again counts as a new one: it says "still right today".
    Bills are printed all the same.

### 8.2 Data model

One migration, tenant tables with RLS, both insert-only (no UPDATE or DELETE for the app, a trigger for the owner).

- **`currency_rates`** (business level): `seq` (1, 2, 3 … per business, unique), `enabled`, `currency` (`SOS`), `rate_milli` (shillings for one dollar × 1000: 571.5 = 571_500; null only while it was
  never set), `step` (whole shillings), `rate_set_at` (when the rate was last typed: a change of the rounding does not make an old rate young), `by_membership_id`, `by_name`, `created_at`. The row with the highest `seq` is what counts. Two people at
  once queue on the business row.
- **`receipt_rates`**: `order_id` (unique: one per bill; no foreign key, as a Relay's print may arrive before its order, like `kitchen_reprints`), `location_id`, `currency`, `rate_milli`, `step`, `source` (`browser` / `relay`), `printed_at`,
  `by_membership_id`, `by_name`.
- On the Relay: SQLite `live_receipt_rates`, the same for its own bills.
- Permission `currency:rate` for the Owner and Manager roles, and for own roles that have `business:manage`. No other existing row changes: no order, payment, balance or entry.

### 8.3 Journal entries

None. `test/money-agrees.test.ts` prints bills with the second currency on, and every figure must be what it was without.

### 8.4 API and permissions

- `GET /businesses/:id/second-currency` (`currency:rate`; any scope reaching the business): now, whether the rate is old, who set what, and the venues whose Relay is too old to print it.
- `PUT /businesses/:id/second-currency/rate` `{ rate, confirmJump? }` (`currency:rate`).
- `PUT /businesses/:id/second-currency` `{ enabled, step }` (`business:manage`, whole business; 409 `NO_RATE` when it is turned on without a rate).
- `GET /orders/:id/receipt` carries `second: { currency, amount, rateMilli, kept } | null`, worked out in one place (`receiptOf` in pos-core), for the till, the Relay and the browser.
- `POST /orders/:id/receipt/printing` (`pos:use`): keeps the rate and answers the receipt to print. The till calls it before the browser prints. On the cloud 409 `RELAY_OWNED` at a Relay location.
  Sent twice, it is kept once.
- `GET /me/nav-counts` gets `oldRates` (null without the permission).

### 8.5 Relay and offline

- The rate goes down with the receipt settings (`receipt.second`, left out by an older cloud). `POST /orders/:id/receipt/print` keeps the rate, queues the paper and writes the event in one transaction. Without the
  internet it prints with the last rate it has.
- New event `receipt.rate_kept` with the rate used. The cloud saves it as it was printed, also when HQ has another rate by then. The first one wins.
- A Relay that takes over gets the kept rates of the bills it takes over.
- A tablet cut off from its Relay prints nothing, as before.
- **One new version, 0.1.11**: table orders, reprints, this and staff credit (slice 6). Older Relays go on printing without the line, and HQ names them.

### 8.6 Screens

Mockups in `docs/design/12 phase 9/`.

| Screen                                         | Mockup                    |
| ---------------------------------------------- | ------------------------- |
| Settings > Taxes & currency (since 2027-01-02) | `second-currency`         |
| The same, a rate far from the last one         | `second-currency-jump`    |
| The paper and the till's receipt screen        | `receipt-second-currency` |

### 8.7 Tests, written first

- The amount: worked out by hand for each rounding, half to even, and a property test that it is within half a step of rate × total and exact in BigInt.
- A bill printed, the rate changed, printed again: the same amount; the same after a restart of the Relay and after a lost answer. Two prints at once: one kept rate.
- Off: receipts, their bytes from the Relay's printer and the API's answer are as before.
- With it on: random sales, refunds and prints change nothing in the books, reports and drawer (`money-agrees`).
- Permissions: a waiter cannot type a rate; a manager of one venue can, but cannot turn it on or change the rounding; another organisation gets 404 / 403; nothing can be updated or deleted in the database.
- A rate 20% away is refused until confirmed. A rate older than 24 hours is counted.
- Relay: the paper has the line, offline too; the event arrives once and before its order too; the takeover hands kept rates over.

### 8.8 Not included

Other currencies, a rate from the internet, a rate per venue, taking shillings at the till, and the second amount on invoices, quotations, X and Z reports or the storefront.

**Risks.** An old rate misleads guests: HQ warns. Staff may take the second amount as cash and the drawer is then short: the line says "about" and the drawer stays in dollars. Printing with the browser's own menu instead of the
Print button keeps no rate.

**Publish:** Railway API, Vercel HQ and terminal. **Migration:** yes. **New Relay version:** yes (0.1.11), for venues that print through one.

## 9. Slice 6: staff credit and credit transfers, with their reports

Status: **built 2026-12-29**; the till's part on a Relay is in Relay 0.1.11, prepared and not released.

**Goal.** Staff may put a bill on their own account up to a limit and pay it back; a debt can move between two customers or two staff. Reports: per person opening,
new, repaid, written off, closing, limit and age; and every transfer with who and why.

**Done when** what staff owe equals account 1060 on any day, what customers owe still equals 1050, a transfer has changed neither, and no way was found to approve one's own.

### 9.1 Decisions

1. **Approved by the owner on 2026-12-29**, which replaces "no staff credit" (2026-12-24). **Off** until the owner turns it on. Turned off again, nothing new goes on an account; what is owed can still be paid back.
2. **An account per person**, opened by hand in HQ with a limit and the days until a bill is due. Nobody has one by themselves. It starts at the business's own numbers: $100.00 and 30 days **(recommended)**.
3. **1060 Owed by staff**, a new system account apart from 1050. Everything on a staff account posts there. The report must equal it, and it joins the hourly check.
4. **Every bill put on a staff account needs a manager**: somebody signed in with `customers:manage`, or a manager's PIN **(recommended)**. A guest needs one only over the limit; staff stand at the till themselves.
5. **Over the limit, on hold, or with somebody who left: refused**, also with a PIN **(recommended)**. The owner raises the limit or takes the hold off in HQ. The automatic hold follows the same number of days late as guest credit.
6. **Nobody approves their own.** A person cannot put a bill on their own account by their own approval, refund a bill to it, take their own repayment, or open, raise, hold, write off or move it. People are compared, not
   their roles or places. There is no exception for a lone owner here.
7. **Paid back** in cash (drawer or till), by bank, by card, or **from wages**. The payroll provider's results say what was taken off a person's pay; whoever records it says how much of that was for this debt, never more than the
   results have, and never twice. Tably books Dr 2420, Cr 1060. **It never decides, suggests or sends a deduction.** A pay run with such a repayment cannot be reversed until the repayment is undone.
8. **Given up** like a guest's debt: one asks, another agrees, account 6600, in the same register, marked "Staff". The person who owes can do neither.
9. **A transfer** moves a debt from one customer to another, or from one member of staff to another. Never between customers and staff. One asks with a reason, **another person** agrees (`credit:transfer`, owners), and neither may be a
   party to it. A lone owner cannot agree to their own request: a manager asks **(recommended)**. It posts one entry, both lines on 1050 (or both on 1060), so what is owed in total stays the same.
10. **Never more than is owed** on closed bills, looked at again at the yes. The receiver needs an account; going over their limit is shown to whoever agrees and allowed **(recommended)**. What is moved keeps the due day of the oldest
    bill it comes from, so moving a debt does not make it young.
11. **Undone once** by one person with the same right, with the opposite entry, unless the receiver owes less than the amount by now (409 `ALREADY_PAID`): then it is moved back with a new transfer **(recommended)**.
12. **What the till shows.** A member of staff is found by name and marked "Staff". What they owe is shown only to people who may approve **(recommended)**; colleagues need not know.
13. **Not a customer.** Staff accounts are in no customer list, segment, merge, invoice or quotation, and count in no customer figure.
14. **The reports** are for owners and bookkeepers, over the whole business.

### 9.2 Data model

One migration; every table with RLS.

- **`customers.membership_id`** (null for everybody there is): a row with it is a staff account's person. Unique per business, fixed once set. Name only: a trigger keeps it equal to the person's name; a check allows no phone, e-mail, tax details,
  merge or deletion on it. Their limit, due days and hold are a `guest_accounts` row, their bills are payments with method `account`, their repayments `guest_credit_entries`: the same sums as for guests, worked out in one place.
- **`businesses`**: `staff_credit_enabled` (false), `staff_credit_limit_minor` (10,000), `staff_credit_due_days` (30).
- **`staff_credit_changes`** (insert-only): turned on or off, numbers changed, account opened, limit or days changed, hold put on or taken off; who and when, with what it was before.
- **`guest_credit_entries`**: method `wages`, with `pay_run_id`.
- **`credit_transfers`**: from, to, amount, reason, status `waiting` → `approved` / `rejected` / `withdrawn`, once; who asked, who decided, `entry_date`, `due_on`; undone once. Triggers: never deleted, the amount and the people never change, asked and
  decided by two people, both parties of one kind.
- Account 1060 for every business (balance zero). A business that uses that code for something else keeps it, and cannot turn staff credit on (409 `ACCOUNT_TAKEN`): codes never change.
- Permissions: `staff_credit:manage` and `credit:transfer` (Owner), `reports:staff_credit` and `reports:credit_transfers` (Owner, Bookkeeper).

No existing bill, payment, balance or entry changes.

### 9.3 Journal entries

| What                              | Dr                        | Cr          | Source                   |
| --------------------------------- | ------------------------- | ----------- | ------------------------ |
| A bill on a staff account, closed | 1060                      | sales, 2100 | `order`, as always       |
| Its refund to the account         | sales, 2100               | 1060        | `refund`                 |
| Paid back                         | 1000 / 1010 / 1100        | 1060        | `guest_credit_payment`   |
| Paid back from wages              | 2420                      | 1060        | `guest_credit_payment`   |
| Given up                          | 6600                      | 1060        | `guest_credit_write_off` |
| Moved from A to B, customers      | 1050                      | 1050        | `credit_transfer`        |
| Moved from A to B, staff          | 1060                      | 1060        | `credit_transfer`        |
| Undone                            | the opposite of the entry |             | the same                 |

No entry names a person: names are in the records.

**An example, worked out.** Marco has $100.00 of limit. A lunch of $20.00 and 8.875% tax goes on the account: Dr 1060 $21.78, Cr 4000 $20.00, Cr 2100 $1.78. Another of $30.00: Dr 1060 $32.66, Cr 4000 $30.00, Cr 2100 $2.66. Owed: $54.44.
The pay run's results took $40.00 off Marco's pay, of which $30.00 was for this: Dr 2420 $30.00, Cr 1060 $30.00. Owed: $24.44, of the second bill. $10.00 of it moves to Ana: Dr 1060 $10.00, Cr 1060 $10.00. Marco owes $14.44, Ana $10.00 with the second
bill's due day, 1060 is still $24.44. The report: Marco opening 0, charged 54.44, paid 30.00 (wages 30.00), moved −10.00, closing 14.44; Ana moved +10.00, closing 10.00.

### 9.4 API and permissions

| Route                                                                        | Permission                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `GET /businesses/:id/staff-credit`                                           | `staff_credit:manage`, whole business                            |
| `PUT /businesses/:id/staff-credit/settings`                                  | the same                                                         |
| `POST /businesses/:id/staff-credit/accounts` (person, limit, days)           | the same, not one's own (403 `OWN_CREDIT`)                       |
| `GET /staff-accounts/:id`                                                    | the same                                                         |
| `PUT /staff-accounts/:id`, `POST …/hold`, `…/payments`, `…/write-offs`       | the same, not one's own                                          |
| `POST /customers/:id/credit/transfers`, `POST /staff-accounts/:id/transfers` | `customers:manage` / `staff_credit:manage`, not one's own        |
| `POST /credit-transfers/:id/approve`, `/reject`, `/undo`                     | `credit:transfer`, whole business, another person, never a party |
| `POST /credit-transfers/:id/withdraw`                                        | whoever asked                                                    |
| `GET /businesses/:id/staff-credit-report?from&to`                            | `reports:staff_credit`, whole business                           |
| `GET /businesses/:id/credit-transfers?from&to`                               | `reports:credit_transfers`, or `credit:transfer`; whole business |

At the till (cloud and Relay alike, pos-core): `POST /orders/:id/payments` with a staff account needs a manager who is somebody else (403 `APPROVAL_REQUIRED`, `OWN_CREDIT`), 409 `STAFF_CREDIT_OFF`, `STAFF_LEFT`, `OVER_LIMIT`, `ON_HOLD`. `POST /shifts/:id/cash` with
one takes a repayment, not from the person who owes. Lock order as for write-offs: customers of the business, then accounts by id, then the request.

### 9.5 Relay and offline

- The customers' copy carries staff accounts, marked, with every membership of the person and whether they may be used. **Only to a Relay from 0.1.11 on**: an older one would take them for guests and ask for no manager. HQ names those venues.
- No new event: `payment.captured`, `refund.issued` and `cash.moved` carry the account's id as for guests, and the cloud posts to 1060. It never refuses what a till took.
- Without the internet the Relay goes on from the last balances, and a manager is asked anyway. A tablet cut off from its Relay takes no payment.
- Transfers and wages are HQ's only. A transfer reaches the Relay with the next copy.

### 9.6 Screens

Mockups in `docs/design/12 phase 9/`.

| Screen                                                      | Mockup                  |
| ----------------------------------------------------------- | ----------------------- |
| Staff > Staff credit: the accounts, on or off               | `staff-credit`          |
| One person: bills, repayments, hold, what may be done       | `staff-account`         |
| Paid back from wages                                        | `staff-credit-wages`    |
| Moving a debt (customer or staff)                           | `credit-transfer-ask`   |
| Reports > Finance > Credit transfers, with the waiting ones | `credit-transfers`      |
| Reports > Finance > Staff credit                            | `staff-credit-report`   |
| The till: a bill on a staff account, with a manager's PIN   | `terminal-staff-credit` |

### 9.7 Tests, written first

- The example of §9.3, to the cent, in the books, the report and the cash flow.
- Off by default; turned off with debts open; a business with its own 1060.
- One's own: every action of decision 6 refused, also with a second membership, a manager's PIN of the same person, and on the Relay.
- Wages: more than the results' deduction, the same deduction twice, a run not posted or reversed, two at once, the run reversed afterwards.
- Transfers: more than owed, paid meanwhile, asked and agreed by one person, a party agreeing, customer to staff, two yeses at once, undone twice, undone after it was paid, a customer merged, deleted or both parties merged into one.
- The customer ledger, statements, guest credit and write-off pages with transfers and staff in them: each equals its account. Staff in no customer list, segment, merge, invoice or quotation.
- `money-agrees` with staff bills, repayments and transfers between the random steps; the hourly check finds a 1060 that does not fit.
- Every role and scope; another organisation. Relay: old and new version, offline, replay, takeover.

### 9.8 Not included

Asking for credit or seeing one's own balance on the terminal, advances on wages, interest, instalments, sending deductions to the payroll provider, moving a debt between customers and staff, and e-mails to staff.

**Risks.** Taking money off wages is limited by law and differs per US state: the payroll provider or an adviser must confirm it. A debt given up for staff may count as pay for taxes: the accountant decides. Staff who take payments
could hide a shortage as credit, hence the second person.

**Publish:** Railway API, Vercel HQ and terminal. **Migration:** yes. **New Relay version:** yes (0.1.11, with slice 5).

## 10. Slice 7: fixed assets

Status: **built 2026-12-29**.

**Goal.** A register of what the business owns: what it cost, the loss in value each month, and what is left.

**Done when** the register equals account 1500 less 1590 on any day, each asset's month posts once whatever runs twice, and equipment that is in the books already cannot be booked again.

### 10.1 Decisions

1. **Four accounts**: 1500 Equipment and furniture, 1590 Accumulated depreciation, 6700 Depreciation, 6710 Gain or loss on assets sold. Codes can never change, so where a business already has one of them for something of its own, Tably takes
   the next free number (1591, 6701…) and remembers which account does what. Its own 1500 is used as it is when its name says that it is equipment, furniture or fixed assets **(recommended)**.
2. **1590 is Tably's own**: no entries by hand. **1500 stays open to them**, like 2300: equipment on a loan is typed there. What is on 1500 and not in the register is a figure of its own on the page, with a button to register it.
3. **Straight line only**: (cost − value at the end) ÷ months, in whole cents; the last month takes what is left over, so it ends exactly at the value at the end. An asset may also keep its value (land, art): no months.
4. **Whole months** **(recommended)**: the month it is first used counts in full, the month it is sold not at all.
5. **Each month** posts on its last day: Dr 6700, Cr 1590, one entry per venue with all its assets. A job looks every hour, so a missed day is made up. An asset and a month are unique in the database: a second one is impossible, whatever runs twice.
   A locked month is never touched: it posts on the first open day, marked late.
6. **Adding asks how it is in the books today**, because that is where a purchase gets booked twice:
   - _Paid from the bank_: Dr 1500, Cr 1100.
   - _On account 1500 already_ (a supplier bill, or typed by hand): choose the line. **Nothing posts.**
   - _Booked as an expense_ (a bill, an expense, or typed by hand): choose the line. It moves: Dr 1500, Cr that expense account.
   - _Owned before Tably_: Dr 1500, Cr 1590 for what it has lost already, Cr 3900 for the rest.

   A line can hold several assets, never more than its amount less its credit notes. For the first and the last, Tably looks for the same amount in the books within 60 days and asks "Is it this one?" before it posts **(recommended)**.

7. **A supplier bill can have an equipment line**: account 1500 joins the accounts of a bill's lines. It posts once, with the bill; the register then takes it from there. Stock still comes in through purchase orders only.
8. **Sold or scrapped**: posts what is left and the difference, money into the bank **(recommended**: a drawer sale is paid in at the bank first). Not dated before the asset's last entry. Undone once; the months between are made up by the job.
9. **Never deleted.** A mistake is undone with the opposite entry, with who, when and why; the line it was taken from is free again. Name, kind and note can be changed, and each change is kept. Cost, value at the end and months cannot: undo it and add it again
   **(recommended)**.
10. **What an asset stands on cannot be pulled away**: a credit note on its bill line, Change or Delete of its manual entry and undoing its expense are refused (409 `ASSET_REGISTERED`) until the asset is undone.
11. **Per venue**, or the head office. An asset does not move between venues yet.
12. **Cash flow**: 1500, 1590 and 6710 are under investing. Equipment bought on a supplier bill is paid through 2300 and stays with the suppliers under operating: the page says so.
13. **Permissions**: `assets:view` sees the register, `assets:manage` adds, sells and undoes. Owner and Bookkeeper, for the whole business.

### 10.2 Data model

One migration; every table with RLS.

- **`accounts.purpose`** (null for all there are): `asset_cost`, `asset_lost`, `asset_expense`, `asset_result`, one of each per business.
- **`fixed_assets`**: business, venue, name, kind (equipment, furniture, computers, vehicle, building work, other), note, `how` (`bank` / `booked` / `expense` / `owned`), `journal_line_id` for the two that take a line, `on_books_from`, cost, value at the end, lost before,
  first month, months; who and when; `undone_*` set once. Triggers: money, days and venue never change, never deleted.
- **`depreciation_runs`** (one entry each: venue, month) and **`asset_depreciation`** (insert-only: asset, month, amount, run; **unique per asset and month**). A deferred check: the run's entry is the sum of its assets.
- **`asset_disposals`**: sold or scrapped, day, money, reason; one live one per asset; undone once.
- **`asset_changes`** (insert-only): name, kind and note, before and after.
- Permissions `assets:view`, `assets:manage`. The function `fixed_asset_targets()` gives the job ids only.

No existing balance, entry, bill or expense changes. The new accounts start at zero.

### 10.3 Journal entries

| What                  | Dr                          | Cr                    | Source                                         |
| --------------------- | --------------------------- | --------------------- | ---------------------------------------------- |
| Paid from the bank    | 1500                        | 1100                  | `fixed_asset`                                  |
| On 1500 already       | nothing                     |                       |                                                |
| Moved from an expense | 1500                        | the expense account   | `fixed_asset`                                  |
| Owned before          | 1500                        | 1590, 3900            | `fixed_asset`                                  |
| A month               | 6700                        | 1590                  | `depreciation`, late if so                     |
| Sold or scrapped      | 1590, 1100, 6710 for a loss | 1500, 6710 for a gain | `asset_disposal`                               |
| Undone                | the opposite of all of it   |                       | `fixed_asset_undo`, or the disposal's opposite |

**An example, worked out.** An espresso machine for $6,000.00 is paid from the bank on December 3, 2026: Dr 1500, Cr 1100. It is worth $500.00 after 60 months: $5,500.00 ÷ 60 = $91.66, and $92.06 in the last month (59 × 91.66 + 92.06 = 5,500.00). December, January
and February post $91.66 each: 1590 is $274.98 and the register shows $5,725.02 left. It is sold on March 10, 2027 for $5,000.00: Dr 1100 $5,000.00, Dr 1590 $274.98, Dr 6710 $725.02, Cr 1500 $6,000.00. March posts nothing. 1500 and 1590 are both zero, and the cost of
owning it was 274.98 + 725.02 = $1,000.00, which is what was paid less what came back.

An oven of $4,000.00 was entered in October as Repairs, 6520. Moved with its own day: Dr 1500 $4,000.00, Cr 6520 $4,000.00; no money moves. 40 months, worth nothing at the end: October, November and December post $100.00 each at once, because those months have ended.

### 10.4 API and permissions

| Route                                                                      | Permission                      |
| -------------------------------------------------------------------------- | ------------------------------- |
| `GET /businesses/:id/fixed-assets?asOf`, `GET /fixed-assets/:id`           | `assets:view`, whole business   |
| `GET /businesses/:id/fixed-assets/lines?on=equipment\|expense&q`           | `assets:manage`, whole business |
| `POST /businesses/:id/fixed-assets` (form-made id: sent twice, added once) | the same                        |
| `PATCH /fixed-assets/:id` (name, kind, note)                               | the same                        |
| `POST /fixed-assets/:id/undo`                                              | the same                        |
| `POST /fixed-assets/:id/disposals`, `POST /asset-disposals/:id/undo`       | the same                        |

Refused: 409 `ALREADY_REGISTERED` (more than is left on the line), `MAYBE_BOOKED` (answers what it found; the person says it is another one), `ASSET_REGISTERED`, `ALREADY_SOLD`, `ALREADY_UNDONE`, `BEFORE_LAST_ENTRY`, `PERIOD_LOCKED`. Everything about the register queues on
one lock per business; lock order: register, then bank.

### 10.5 Screens

Mockups in `docs/design/12 phase 9/`.

| Screen                                                       | Mockup                |
| ------------------------------------------------------------ | --------------------- |
| Finance > Fixed assets: the register on any day, with export | `fixed-assets`        |
| Adding one: how it is in the books today                     | `fixed-asset-add`     |
| One asset: its months, what it posted, changes               | `fixed-asset`         |
| Selling or scrapping it                                      | `fixed-asset-sell`    |
| A supplier bill with an equipment line                       | `supplier-bill-asset` |

### 10.6 Tests, written first

- Straight line for any cost, end value and months (fast-check): the parts add up to the cent, none is below zero, all but the last are equal.
- Both examples of §10.3 in the books, the register, the balance sheet and the cash flow.
- A month once: the job twice, two at the same moment, a missed month, an asset added late, a locked month.
- Booked twice: a line taken twice, two at once, more than is left on it, the same amount in the books, a bill's credit note, Change, Delete and undo of what an asset stands on.
- Sold: a gain, a loss, scrapped, dated too early, twice, undone, then the months made up. An asset undone: every account back to what it was.
- The register equals 1500 less 1590 on every day tried, also with entries typed by hand; the hourly check finds one that does not fit.
- A business with its own 1500, 1590 or 6700. Nothing changes in the books when the migration runs.
- `money-agrees` with assets bought, moved from expenses, months posted, sold and undone between the random steps.
- Every role and scope, another organisation.

### 10.7 Not included

Other methods, tax depreciation (the accountant's work: this is for the books only), sales tax on equipment sold, moving between venues, changing the plan of an asset, photos and maintenance, assets from a purchase order.

**Publish:** Railway API and Vercel HQ. **Migration:** yes. **New Relay version:** no.

## 11. What must be published

Order for each slice: the database migration, the API, the web apps, then the Relay.

| Slice                            | Migration        | Railway API | Vercel HQ | Vercel terminal | Vercel kds | Vercel storefront | New Relay version         |
| -------------------------------- | ---------------- | ----------- | --------- | --------------- | ---------- | ----------------- | ------------------------- |
| 1 Customer ledger, bills by age  | Permissions only | Yes         | Yes       | –               | –          | –                 | No                        |
| 2 Cash flow, balance transfer    | Yes, small       | Yes         | Yes       | –               | –          | –                 | No                        |
| 3 Write-off register, reprints   | Yes              | Yes         | Yes       | –               | –          | –                 | **Yes**, for reprints     |
| 4a Invoices                      | Yes              | Yes         | Yes       | –               | –          | –                 | No                        |
| 4b Quotations                    | Yes              | Yes         | Yes       | –               | –          | Yes               | No                        |
| 5 Second currency                | Yes              | Yes         | Yes       | Yes             | –          | –                 | **Yes**, for its printers |
| 6 Staff credit, credit transfers | Yes              | Yes         | Yes       | Yes             | –          | –                 | **Yes**                   |
| 7 Fixed assets                   | Yes              | Yes         | Yes       | –               | –          | –                 | No                        |

- At a Relay venue the till comes from the Relay, not from Vercel. Relay 0.1.9 is prepared and not released: its table orders go out with slice 3's reprints as **0.1.10**, when the
  owner says so. Since 2026-12-29 it is **0.1.11**, one version with slices 5 and 6 as well; 0.1.10 is never released by itself.
- The owner runs the migrations on the live database, after a rehearsal on a local copy of a fresh backup.

## 12. Later

Monthly statements by e-mail; paying an invoice at the till; undoing a customer merge; the indirect cash flow; other depreciation methods; taking a second currency as
payment.

## 13. Questions, answered 2026-12-28

1. **Second currency**: the Somali shilling (SOS).
2. **Its rate**: typed by hand by the owner or a manager, with a warning after a day. Each bill keeps the rate it was printed with. The books stay in US dollars.
3. **Write-offs**: two people; a lone owner may approve their own, clearly marked in the register.
4. **Staff credit**: decided before slice 6. None of it is built until then.
5. **Quotations**: a customer's yes only makes a draft invoice. A person issues it.
6. **Cash flow**: card payments not yet paid out count as cash, on their own line.
7. **Way of working**: slices 1 and 2 in one go, mockups checked against this plan without waiting; then a yes before each later slice.

### For slice 3, answered 2026-12-28

8. **Printing a kitchen ticket again**: everybody who takes orders, with a reason and without a manager's PIN. Every reprint shows who did it, when and why.
9. **Asking for a write-off**: a manager of one venue may. Somebody with the right to approve (`customers:write_off`) must agree.
10. **Undoing a write-off**: one person, and the register shows who.
11. **The Relay**: one release, 0.1.10, with table orders (prepared as 0.1.9) and reprints. It is not released until the owner says so. (Replaced by 23.)

### For slice 4, answered 2026-12-28

12. **Split it**: yes, invoices first (4a), quotations after (4b).
13. **Catering in the sales reports**: typed invoices count, on their own "Invoices" line, so sales equal the profit and loss.
14. **Credit notes**: owners only, with a reason. Managers issue invoices but cannot make a debt smaller.
15. **Customers who pay no sales tax**: built, with the reason and certificate number on the invoice. Nobody is tax-free until somebody sets it.
16. **Deposits before an event**: later. Until then the money is taken once the invoice is issued.
17. **The first invoice number**: 1. The owner may change it until the first invoice is issued, never after.
18. **A deleted customer's name on issued invoices**: name and address stay there, because the business must be able to show its invoices. **The accountant still has to confirm this.**

### For slices 4b to 7, answered 2026-12-29

19. **Order**: 4b, 5, 6, 7 without a yes in between; the owner publishes everything once, at the end.
20. **Staff credit**: approved, which replaces the "no" of 2026-12-24. Off by default, the report equals 1060, nobody approves their own credit or transfer, and Tably never decides a wage deduction.
21. **Second currency**: printed bills only, off by default, each bill keeps its first printed rate, the books stay in US dollars.
22. **Fixed assets**: a month posts once, the register equals 1500 less 1590, and buying equipment is never booked twice.
23. **One new Relay version** for table orders, reprints, slice 5 and slice 6: 0.1.11. Not released.

What a slice's text leaves open is decided by the recommendation, marked **(recommended)**, and listed for the owner in the progress report.

## 14. How each slice is built

As in phase 8 (§14 there): full detail in this plan, mockups, tests for the money and permission rules first, then the code; lint, typecheck, every test and
`pnpm test:e2e:fresh`; one commit per slice, pushed to `phase-1`, and the next only when GitHub's checks are green. Publishing only when the owner asks. Progress goes into `docs/phase-9-progress.md`. `CLAUDE.md`,
`docs/design-map.md` and `docs/sidebar-gap-list.md` (which calls quotations, staff credit and credit transfers "not needed") are kept true in the same slice.
