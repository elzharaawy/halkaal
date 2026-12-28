# Phase 9 plan: who owes what, where the cash went, and the rest of the finance pages

Status: **approved 2026-12-28**. Slices 1 (§4) and 2 (§5) are built in one go; each of slices 3 to 7 waits for the owner's yes and is
written out before it is built. The answers to the questions are in §13. Progress and results: `docs/phase-9-progress.md`.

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

   | Slice | Permission                 | Page or action                           | By default                                                    |
   | ----- | -------------------------- | ---------------------------------------- | ------------------------------------------------------------- |
   | 1     | `reports:customer_ledger`  | Customer ledger and statements           | Owner, Manager, Bookkeeper, own roles with `customers:manage` |
   | 1     | `reports:supplier_aging`   | Supplier bills by age, supplier payments | Owner, Manager, Bookkeeper, own roles with `inventory:manage` |
   | 2     | `finance:cash_flow`        | Cash flow statement                      | Owner, Bookkeeper, own roles with `finance:view`              |
   | 2     | `finance:transfer`         | Balance transfer                         | Owner, Bookkeeper, own roles with `finance:manage`            |
   | 3     | `reports:write_offs`       | Write-off register                       | Owner, Bookkeeper                                             |
   | 3     | `reports:kitchen_reprints` | Kitchen reprint audit                    | Owner, Manager                                                |
   | 4     | `invoices:manage`          | Invoices and quotations                  | Owner, Manager                                                |
   | 5     | `currency:rate`            | Set the second currency and its rate     | Owner, Manager                                                |
   | 6     | `staff_credit:manage`      | Staff credit, its limits and its report  | Owner                                                         |
   | 6     | `credit:transfer`          | Move a debt, and the report              | Owner                                                         |
   | 7     | `assets:manage`            | Fixed assets                             | Owner, Bookkeeper                                             |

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

**Goal.** One list of every debt given up: who asked, who agreed, for whom, how much and why. One line for every kitchen ticket printed again: who, which
tablet, order, items and time.

**Main decisions**

- **A write-off needs two people**: one asks (`customers:manage`), another agrees (`customers:write_off`). It posts Dr 6600, Cr 1050, as today, only when agreed.
  Nobody agrees to their own. A lone owner may approve their own; the register marks it clearly.
- Today's write-offs stay as they are and show "no second person". Undone ones stay on the list, with who undid them.
- The till gets **Print again** on a sent order: the kitchen sees "REPRINT", so nothing is cooked twice. It needs a reason. The Relay makes the record in the
  same transaction as the print job and sends it as an event, also after working offline.
- "Print again" for failed jobs on the venue PC is recorded too, marked "had not printed", because the paper may have come out after all.
- A venue without a Relay has no kitchen printer, so it has nothing to list.

**Risks.** Changing who may write off changes a right owners have now. A reprint without the mark means food made twice. The register names guests:
deleted ones show as "Deleted customer".

**Publish:** Railway API, Vercel HQ and terminal. **Migration:** yes. **New Relay version:** yes, for reprints; the register works without it.
**Size: medium.**

## 7. Slice 4: invoices and quotations

**Goal.** Priced offers a customer accepts online, and invoices with a number, a due day and payments. Done when a quotation books nothing until it is an
invoice.

**Main decisions**

- **Two kinds of invoice, or sales would count twice.** For bills already on a customer's account: a document only, because the sale is posted. For work
  outside the till (catering): it posts Dr 1050, Cr revenue, Cr 2100 on its day.
- Same customers, same account 1050, same payments (oldest first) and limits as guest credit. An invoice joins the customer ledger of slice 1.
- Numbers run without gaps per business. An issued invoice never changes: a credit note corrects it.
- Prices as everywhere: before tax, tax added on top, in dollars. A quotation keeps its prices until the day it ends.
- The customer opens a secret link (kept out of the logs, like status links), sees the quotation and says yes or no with their name; the time is kept. A yes makes a
  **draft** invoice; a person issues it.

**Risks.** The largest: revenue from outside the till. The sales summary, the sales tax report and the hourly check compare sales with revenue accounts and must
know invoices, or they report a difference. A public page needs the guest rules (rate limit, no caching, retention). Stock is not taken by an invoice, so
food cost of catering stays a count difference unless a recipe is used.

**Publish:** Railway API, Vercel HQ and storefront. **Migration:** yes. **New Relay version:** no; paying an invoice at the till is left out. **Size: large.**
Can be split: invoices first, quotations after.

## 8. Slice 5: second currency on printed bills

**Goal.** The bill shows the total in dollars and in one second currency. The books do not change.

**Main decisions**

- **Print only**: one line under the total, "about SOS 000,000 (rate 000)", on receipts from the Relay and from the browser, and on the receipt on screen. Never on a
  payment, a report or an entry, and no till takes it as payment.
- The Somali shilling (SOS), off by default per business. The rate is typed by hand; every rate is kept with who and when, and never changed (insert-only).
- **A bill keeps the rate it was printed with** (answer 2): the rate is saved with the bill the first time it is printed, so printing it again tomorrow
  gives the same amount.
- Rounded to what people pay with, set with the currency (for example whole shillings, or the nearest 500).
- The currency is written as letters (SOS), because receipt printers and the PDF font do not have every sign.
- "US dollars only" (phase 1) stays true for the money itself.

**Risks.** An old rate misleads guests: HQ warns when it is more than a day old. A Relay without internet prints its last rate. Staff may take the second amount
as cash and the drawer is then short: the line says "about" and the drawer stays in dollars.

**Publish:** Railway API, Vercel HQ and terminal. **Migration:** yes. **New Relay version:** yes, for venues that print through one. **Size: small to medium.**

## 9. Slice 6: staff credit and credit transfers, with their reports

**Goal.** Staff may put a bill on their own account up to a limit and pay it back; a debt can move between two customers or two staff. Reports: per person opening,
new, repaid, written off, closing, limit and age; and every transfer with who and why.

**Main decisions**

- **It overturns "no staff credit" (2026-12-24)**, so the owner decides before this slice. Off until the owner turns it on.
- A new system account, **1060 Owed by staff**, apart from 1050. The report must equal it, and it joins the hourly check.
- The same rules as guest credit (limit, hold, due day, a manager's PIN), and nobody approves their own.
- Paid back in cash, by bank, or from wages: the provider's results bring the deduction (Cr 2420), and Tably books Dr 2420, Cr 1060. Tably never decides what may be
  taken off wages.
- **A transfer** posts one entry, both lines on 1050 (or both on 1060): the total stays, both balances change by the same amount. Never between customers and
  staff. It cannot exceed what is owed, needs a reason and a second person, and is undone with the opposite.

**Risks.** Taking money off wages is limited by law and differs per US state: the payroll provider or an adviser must confirm it. Staff who take payments
could hide a shortage as credit, hence the second person. The customer ledger of slice 1 needs a transfer column. Guest credit is used by the till, the Relay and
merges, so all three change.

**Publish:** Railway API, Vercel HQ and terminal. **Migration:** yes. **New Relay version:** yes. **Size: large.** Can be split: staff credit first, transfers after.

## 10. Slice 7: fixed assets

**Goal.** A register of what the business owns, its cost, the loss in value each month and what is left. Done when each month posts once.

**Main decisions**

- New accounts: 1500 Equipment and furniture, 1590 Accumulated depreciation, 6700 Depreciation, 6710 Gain or loss on assets sold.
- **Straight line only**: (cost − value at the end) ÷ months, the last month takes the odd cents, so it ends exactly at the end value.
- Adding an asset posts Dr 1500 against bank, a supplier or, for one already owned, 3900. One already typed by hand can be registered without posting again.
- Each month: Dr 6700, Cr 1590, one entry per venue, posted by a job on the month's last day; the source (`depreciation`, asset and month) makes a second one
  impossible. A locked month is not touched: it posts on the first open day, marked late.
- Selling or scrapping posts what is left and the difference. Assets are never deleted.
- The register must equal 1500 less 1590, checked every hour. Cash flow shows buying and selling under investing.

**Risks.** Tax depreciation follows other rules (the accountant's work): this is for the books only. Assets bought before could be booked twice, once as an expense
and once here: the form asks which it is. Equipment bought on a supplier bill today goes to an expense account, so bills need an asset line, which phase 8 left out
on purpose.

**Publish:** Railway API and Vercel HQ. **Migration:** yes. **New Relay version:** no. **Size: medium.**

## 11. What must be published

Order for each slice: the database migration, the API, the web apps, then the Relay.

| Slice                            | Migration        | Railway API | Vercel HQ | Vercel terminal | Vercel kds | Vercel storefront | New Relay version         |
| -------------------------------- | ---------------- | ----------- | --------- | --------------- | ---------- | ----------------- | ------------------------- |
| 1 Customer ledger, bills by age  | Permissions only | Yes         | Yes       | –               | –          | –                 | No                        |
| 2 Cash flow, balance transfer    | Yes, small       | Yes         | Yes       | –               | –          | –                 | No                        |
| 3 Write-off register, reprints   | Yes              | Yes         | Yes       | Yes             | –          | –                 | **Yes**, for reprints     |
| 4 Invoices, quotations           | Yes              | Yes         | Yes       | –               | –          | Yes               | No                        |
| 5 Second currency                | Yes              | Yes         | Yes       | Yes             | –          | –                 | **Yes**, for its printers |
| 6 Staff credit, credit transfers | Yes              | Yes         | Yes       | Yes             | –          | –                 | **Yes**                   |
| 7 Fixed assets                   | Yes              | Yes         | Yes       | –               | –          | –                 | No                        |

- At a Relay venue the till comes from the Relay, not from Vercel. Relay 0.1.9 is prepared and not released; slices 3, 5 and 6 can share one later version, or each
  have its own.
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

## 14. How each slice is built

As in phase 8 (§14 there): full detail in this plan, mockups, tests for the money and permission rules first, then the code; lint, typecheck, every test and
`pnpm test:e2e:fresh`; one commit per slice, pushed to `phase-1`, and the next only when GitHub's checks are green. Publishing only when the owner asks. Progress goes into `docs/phase-9-progress.md`. `CLAUDE.md`,
`docs/design-map.md` and `docs/sidebar-gap-list.md` (which calls quotations, staff credit and credit transfers "not needed") are kept true in the same slice.
