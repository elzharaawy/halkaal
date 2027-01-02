# Phase 5 plan: finance and reports

Status: **approved** (2026-12-21), with the answers to the ten questions in §12 written into the plan. Slice 0
(designs, `docs/design/05 finance/`) is done; slices 1 and 2 follow.

Same shape as `docs/phase-4-plan.md`: one main decision, the rules in pure packages, the ledger rules, then slices
that are each one commit with all checks green. Terms and conventions come from `CLAUDE.md` (integer money, UUIDv7,
`withTenant` + RLS, posted entries are immutable, US dollars only, tax added on top and called "Tax").

## 1. Goal

An owner sees how the business is doing, and a bookkeeper can close the month without a spreadsheet:

- **Sales reports**: what sold, when, how it was paid, by location, day, hour, category, item and staff member.
- **Operations reports**: covers and table turns, kitchen times, voids and refunds with who approved them.
- **The books**: chart of accounts, journal, general ledger per account, trial balance, manual journal entries with
  approval, and reversal instead of editing.
- **Statements**: profit and loss (consolidated or by location, period against period), balance sheet at any date.
- **Money out of the till**: cash taken to the bank, card settlements (with the processor's fees), sales tax set
  aside and paid, tips paid out.
- **Month end**: a period lock so closed months stop changing, and an export for the accountant.
- **Reports hub** with saved favourites and scheduled e-mails (design `Reports – Hub`).

Not goals for this phase (listed again in §13): payroll, bank feeds, an accounting-system sync in both directions,
budgets and forecasts, multi-currency, consolidated groups across organisations.

## 2. The main decision: money reports read the ledger, everything else reads operations

Phases 1 to 4 already post every sale, refund, drawer movement, purchase and stock movement as a balanced journal
entry, dated by the **trading day** on which it happened (Relay events included). So:

```
orders / payments / shifts / stock  ──same transaction──►  journal entries (entry_date = trading day)
        │                                                        │
        ▼                                                        ▼
operational reports (items, hours, staff,              financial reports (P&L, balance sheet,
covers, kitchen times, voids)                          trial balance, sales tax, GL)
        └──────────── a check: sales report totals = revenue, tax and tips in the ledger ────────────┘
```

- **Every figure that is money in a financial report comes from journal lines only.** It is then always balanced,
  always the same whichever screen shows it, and a correction (a reversal) shows up everywhere at once.
- **Operational reports read the operational tables** (`orders`, `order_lines`, `payments`, `kitchen_tickets`,
  `shifts`) because the ledger does not know items, hours or staff. Their money totals must equal the ledger's for the
  same days; a test checks it (§7) and the reconciliation job from phase 4 slice 8 grows a sales check.
- **Reports are by trading day**, never by calendar day of the server, and a location's day uses its own timezone
  and rollover hour (`tradingDay()`).
- **A late Relay event still lands on its own day.** Reports therefore change after the fact until the period is
  locked (§11, decision 4); the UI says "near real-time" for operations and "as posted" for finance, as the design's
  hub does.

## 3. Words

| Term                 | Meaning                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Trading day**      | The location's business day (`dayRolloverHour`), the date every entry and report uses.                           |
| **Period**           | A calendar month of a business (the fiscal year start is a setting, §12). Open or **locked**.                    |
| **Lock date**        | The last day of the latest locked period. Nothing may post on or before it.                                      |
| **Manual entry**     | A journal entry typed in HQ (accruals, rent, depreciation, corrections). Needs approval above a limit.           |
| **Clearing account** | An account money passes through: 1010 card clearing (card sales until the processor pays), 1020 cash in transit. |
| **Settlement**       | The processor's payout of card sales to the bank, less its fees.                                                 |
| **Deposit**          | Cash taken from the safe to the bank.                                                                            |
| **Rollup**           | A per location, per trading day summary row kept for fast operational reports, rebuilt when that day changes.    |

## 4. Money and dates

- Money stays integer cents in `BIGINT *_minor` columns; reports add cents and format once with `formatMinor()`.
  Percentages are computed from cents at display time and never stored.
- Statement columns are periods (month, quarter, year, custom range). Comparisons are period against previous period
  and against the same period last year.
- P&L **by location** uses `journal_entries.location_id`. Costs not tied to a venue (rent of the office, insurance,
  the accountant) are posted to the business's **Head office** location (answer 6): a location of kind `head_office`,
  made the first time it is needed, that has no tablets, drawer, menu or stock. So every entry has a location and the
  columns of a P&L by location always add up to the consolidated one. (Every phase 1-4 posting already has a location.)
- The **fiscal year starts on 1 January** unless the organisation changes it (answer 5:
  `organisations.fiscal_year_start_month`, 1-12, default 1). Year-to-date columns and the year-end close use it.
- Negative amounts in statements are shown in parentheses and danger colour, as in the P&L design.

## 5. Rules in pure packages

`@tably/ledger` grows the statement maths (pure, property-tested with fast-check):

- `profitAndLoss(accounts, balances, layout)`: revenue, cost of sales, gross profit, operating expenses, net, each
  line with its share of revenue. Layout comes from account codes (4xxx revenue, 5xxx cost of sales, 6xxx-7xxx
  expenses) plus an optional `report_group` on the account.
- `balanceSheet(accounts, balances, asOf)`: assets = liabilities + equity, with the current year's result as a
  computed equity line until year end.
- `trialBalance()` already exists; `generalLedger(account, entries)` adds a running balance.
- Builders for the new postings (§6): `depositEntry`, `cardSettlementEntry`, `salesTaxPaymentEntry`,
  `tipPayoutEntry`, `manualEntry` (validation: at least two lines, balanced, no system-only account such as 1200
  inventory, whose balance only stock movements may change).

`@tably/pos-core` grows the operational aggregations shared with the Relay's X/Z reports where they overlap
(`salesSummary(orders, payments)`, next to today's `shiftReport`), so the Z report and the HQ sales summary can never disagree.

## 6. Data model (Postgres; every table below is a tenant table)

| Table                   | Level    | What                                                                                                                                 |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `accounting_periods`    | business | `period_start`, `period_end`, `status` open / locked, `locked_by_name`, `locked_at`. Trigger: no posting on or before the lock date. |
| `manual_entry_requests` | business | A manual entry waiting for approval: draft lines (JSON), who asked, who approved; posting makes the entry.                           |
| `bank_deposits`         | location | Cash to the bank: amount, slip number, from which shifts; posts Dr 1100 / Cr 1020.                                                   |
| `card_settlements`      | business | Processor payout: gross, fees, net, period covered, `source` (`manual` now); posts Dr 1100 + Dr 6400 fees / Cr 1010.                 |
| `tax_payments`          | business | Sales tax paid for a period: Dr 2100 / Cr 1100.                                                                                      |
| `tip_payouts`           | location | Tips paid to staff, from the drawer (Dr 2200 / Cr 1000, a paid-out on the shift) or with payroll later (Dr 2200 / Cr 2400).          |
| `daily_sales_rollups`   | location | Per trading day: net, tax, tips, refunds, covers, orders, by hour / category / item / staff (JSON columns).                          |
| `report_schedules`      | business | Which report, filters, cadence, recipients (members only), last sent.                                                                |
| `report_favourites`     | user     | Starred reports on the hub (per membership).                                                                                         |

New accounts, in `US_HOSPITALITY_CHART` and added to existing charts by a migration (like 0022 and 0037): **6400 Card
processing fees**, **2400 Wages payable** (tips paid with payroll) and **3100 Retained earnings** (year-end close).

Other changes: `locations.kind` (`venue` default, `head_office`; one head office per business, partial unique index;
POS, stock and Relay routes refuse a head office), `organisations.fiscal_year_start_month`, and the
`journal_entries.late_of` link of §8.

Interfaces so a later slice can swap the implementation without touching callers (answers 2 and 4):

- `SettlementSource` (`apps/api/src/finance/settlements.ts`): turns input into settlement rows. Slice 7 ships
  `manualSettlements` (typed in HQ); a processor's file import is a second implementation with its own parser.
- `Mailer` (`apps/api/src/mail.ts`): `send({ to, subject, text, html?, attachments? })`. `ResendMailer` (API key in
  `RESEND_API_KEY`, sender in `MAIL_FROM`) in production, `LogMailer` in development and tests (writes to the log and
  keeps the last messages for assertions). Nothing else calls Resend.

All insert-only except `accounting_periods` (status moves forward only, trigger), `report_schedules` and
`report_favourites`. Accounts gain `report_group` and `is_system` (system accounts cannot take manual lines).

## 7. Invariants (tested, and checked in production)

1. The trial balance of every business is zero (already true; the reconciliation job checks it).
2. For every location and trading day: the sales summary's net sales, tax and tips equal the ledger's revenue, 2100
   and 2200 movements from sale and refund entries of that day.
3. A rollup equals a fresh computation from the operational tables for its day (rebuilt, then compared, in tests).
4. P&L net profit for a period = the change in retained earnings + current-year result on the balance sheet.
5. Assets = liabilities + equity on every balance sheet.
6. Nothing posts on or before a business's lock date (database trigger, like the posted-entry guards).
7. Card clearing (1010) returns to zero once every day's card sales are settled; cash in transit (1020) once
   deposited. The bank screens show what is still open.

## 8. Late events, locked periods and the Relay

The Relay can deliver a sale days after it happened. Today it posts on its own trading day. With locks:

- A late event whose day is **open** posts as now.
- A late event whose day is **locked** posts on the **first open day** (answer 3): the entry's `entry_date` is that day,
  `late_of` holds the original trading day, the description says so, and the entry links to the sale (its source
  stays the order). It never reopens the period. The **month-end report** of the period it belongs to lists it under
  "Posted after close", and so does the open month's report it landed in.
- Stock deductions follow their sale (phase 4), so they move with it.
- Rollups for the original day are rebuilt (operations reports stay true to when it happened; finance follows the
  ledger).

## 9. HQ screens and designs

Existing images (`docs/design/02 HQ (continue)`): `Reports – Hub`, `Reports – Sales summary`, `Finance – Chart of
accounts`, `Finance – Journal entry`, `Finance – Profit & loss`, `Finance – Balance sheet`. Missing, drawn in slice 0
like phase 4 did (`docs/design/05 finance/`): general ledger, trial balance, period close, bank (deposits and card
settlements), sales tax report and payment, tips payout, operations reports (covers, kitchen times, voids), schedule
dialog, accountant export (QuickBooks Online and CSV). The existing sales summary and hub images show GBP and
discounts (Tably has neither), so slice 0 redraws them in dollars with tax and tips. US wording: the hub's "VAT
return" becomes **Sales tax report**, "£" becomes "$".

Navigation: **Reports** (hub at `/reports`, the inventory reports from phase 4 move under it) and **Finance**
(`/finance/accounts`, `/finance/journal`, `/finance/pnl`, `/finance/balance-sheet`, `/finance/bank`,
`/finance/close`).

## 10. Slices (each its own commit, all checks green)

0. **Designs and decisions** (done): this document approved with the answers in §12; missing boards in
   `docs/design/05 finance/`, recorded in `docs/design-map.md`.
1. **Sales summary and the reports hub** (built): `/reports` (hub, favourites), `/reports/sales` (design `Reports – Sales
summary`: net, tax, tips, refunds, by hour, by category, by payment type), `salesSummary` in pos-core shared with
   the Z report, invariant 2 as a test and as a check in the reconciliation job. Computed on demand.
   As built:
   - **A sale's day is its sale entry's date** (`journal_entries` source `order`), a refund's the date of its reversing
     entry (source `refund`): the cloud dates a sale with the order's trading day, a Relay sale with the trading day it
     was paid. So the report and the books agree by construction, and a late Relay sale shows on the day it was booked.
   - pos-core `salesTotals` (the old body of `shiftReport`, which now spreads it) and `salesSummary` (`sales.ts`):
     totals as the Z report counts them, then net, tax and tips **after refunds** (these are what invariant 2 compares),
     average order (before tax and refunds), every day of the range (net after refunds, refunds on their own day), by
     hour paid (location time, before refunds) and by menu category (after refunds; lines without a menu item are
     "Other").
   - `GET /businesses/:id/sales-summary?from&to&locationId&compare=previous|none` (`apps/api/src/routes/reports.ts`,
     `reports/sales.ts`): `reports:read`; without `locationId` every location the member may see; at most
     `MAX_REPORT_DAYS` (366); answers the previous period of the same length, the ledger's figures (`ledgerSales`:
     revenue accounts, 2100 and 2200 of sale and refund entries) and `matchesLedger`.
   - The hourly reconciliation job also runs `reconcileSales` (each location's last 7 trading days; problem
     `sales_vs_ledger`), so the HQ notice now reads "Stock and sales match the books". It runs for the businesses the
     stock job already visits (those with stock); the rest get it when the reconciliation targets widen (slice 4).
   - `report_favourites` (migrations 0053 / 0054; SELECT, INSERT, DELETE for `tably_app`): `GET /me/report-favourites`,
     `PUT` / `DELETE /me/report-favourites/:key`; keys are `REPORTS` in `@tably/domain` (`report-schemas.ts`), which
     also drives the hub (unbuilt reports shown muted, "later").
   - HQ: Reports in the sidebar opens `/reports` (with `reports:read`; inventory-only roles still land on
     `/reports/inventory`); `/reports/sales` (range chips from the location's trading day, custom dates, location
     select limited to the member's scope, compare on/off, CSV at `/reports/sales/export`; charts are plain SVG in token
     colours). The By item and By staff tabs show as coming (slice 2). The hub's Scheduled panel is an empty state until
     slice 8.
2. **Rollups and item / staff reports** (built): `daily_sales_rollups` built by a BullMQ job per location and day (on payment,
   on a Relay batch touching the day, nightly for safety), sales by item (units, revenue, mix), by staff, menu
   engineering (margin from recipe cost, phase 4). Invariant 3.
   As built:
   - `daily_sales_rollups` (migrations 0055 / 0056; SELECT, INSERT, UPDATE for `tably_app`): one row per location and
     trading day with the day's `DayRollup` (summary, items, staff) and `entries`, the number of sale and refund
     entries it was built from. Entries are insert-only, so **a different count means the day changed** and its rollup
     is stale; this catches payments, refunds, Relay batches and late sales alike, with no hook in those routes.
   - **Freshness on read**: `loadRollups` (`apps/api/src/reports/sales.ts`) compares the counts for the range and
     rebuilds stale days in the request before answering, so a report is never behind the books. The BullMQ job
     `sales-rollup` (every 5 minutes, `rollStaleDays` in `reports/rollup-job.ts`) rebuilds stale days of the last 35
     days of every organisation, listed by the SECURITY DEFINER `sales_rollup_targets(since)` (ids and days only). That
     replaces the per-payment and per-batch triggers and the nightly run of the plan: one scan covers all three.
   - The sales summary now adds up rollups (`mergeSummaries` in pos-core); `freshSalesSummary` computes from the orders
     and refunds. Invariant 3: a pos-core property test (each day's summary, items and staff added up equal the whole
     range at once), an API test, and the reconciliation job (problem `rollup_vs_fresh`).
   - pos-core `salesByItem` (after refunds, voids left out, lines without a menu item grouped by name) and `salesByStaff`
     (orders, covers and net before refunds by who opened the order; tips by who took the payment; voids by who voided;
     refunds by who gave them; keyed by the names on the records).
   - `GET /businesses/:id/sales-items?from&to&locationId&categoryId`: mix, cost each (one portion of the menu item's
     recipe in force today at each location's costs, weighted by units sold per location; modifiers not costed; an
     incomplete cost counts as not costed), margin each, and the class from `menuEngineering` (`@tably/domain`: popular
     at 70% of an even share, profitable at the units-weighted average margin; Kasavana and Smith). Names are the menu's
     current ones. `GET /businesses/:id/sales-staff`. Both `reports:read` in the member's scope.
   - HQ `/reports/sales/items` (category select, tiles, table, menu engineering quadrants; "No recipe" links to the
     recipe) and `/reports/sales/staff`, each with CSV; the three sales pages share `SalesReportBar`.
3. **Operations reports** (built): covers and table turns, kitchen times by station (from ticket bump times), voids and
   refunds with reasons and approvers.
   As built:
   - Computed on demand from the operational records (no rollups): a paid bill belongs to its order's trading day, a
     ticket to the trading day it was sent, a void or refund to the trading day it happened (rows are read with a
     two-day margin in UTC, then kept by `tradingDay()` of their own location).
   - `@tably/domain` `operations-reports.ts`: schemas and the pure maths (`ticketStats`, nearest-rank `percentile`,
     `kitchenSummary`: per station, late from `KITCHEN_LATE_MINUTES`, slowest weekday-hour with at least 3 tickets, the
     late peak; `coversSummary`: covers per bill, time at the table = opened to paid, turns = bills with a table /
     (active tables × days with sales)).
   - API `routes/operations-reports.ts` (`reports:read`, the member's scope, `scopeOf` shared with the sales reports):
     `GET /businesses/:id/kitchen-times` (bumped tickets only, with the previous period's average),
     `/covers`, `/voids-refunds` (voided lines at their gross, refunds with tips; "Whole bill" when a refund gives
     back every item; newest first; `approved` = rows with a manager's approval).
   - HQ `/reports/operations` (covers), `/reports/operations/kitchen`, `/reports/operations/voids` (All / Voids /
     Refunds), CSV at `/reports/operations/export/:report`; the shared header and the `HourBars` chart serve the sales
     and operations pages alike.
4. **Chart of accounts and the journal** (built): `/finance/accounts` (add, rename, archive; `report_group`; system accounts
   locked), `/finance/journal` (search entries, entry detail with its source link), general ledger per account with
   a running balance, trial balance.
   As built:
   - Permissions `finance:view` and `finance:manage` (approve came with slice 5, close comes with slice 8), both
     business-wide (`assertBusinessWide`): a location-scoped member gets 403 `OUT_OF_SCOPE`. Owners have them; the new
     system role **bookkeeper** has both plus `reports:read`; only someone with `finance:manage` may give or take the role.
   - `accounts.report_group` (free text, a heading for the statements) and `accounts.is_system` (migrations 0057 / 0058):
     1010, 1020, 1200-1220 and 2200 (`SYSTEM_ACCOUNT_CODES` in `@tably/ledger`) cannot be renamed or archived. The
     starter chart's other accounts (`isBuiltIn`) can be renamed but not archived, because Tably posts to them by code.
     An archive needs a zero balance (409 `ACCOUNT_HAS_BALANCE`) and no menu category or open order posting to it (409
     `ACCOUNT_IN_USE`). The database backs this up: a trigger keeps every account's code, type and business and a system
     account's name and status, and `tably_app` cannot delete accounts. A code fits its type (`codeFitsType`: 1 assets,
     2 liabilities, 3 equity, 4 / 8 revenue, 5-7 / 9 expenses).
   - API `routes/finance.ts`: `GET|POST /businesses/:id/accounts` (balances on the normal side), `PATCH /accounts/:id`,
     `GET /businesses/:id/journal` (range, location, account, search by description or `JE-` reference, pages of 50),
     `GET /journal-entries/:id` (lines, the source read from its record: "Order #431", "Delivery on PO-0012"; reverses and
     reversed by), `GET /businesses/:id/general-ledger` (opening, debits, credits, closing; the newest 1 000 lines with the
     balance after each, worked back from the closing balance by `balancesNewestFirst`) and
     `GET /businesses/:id/trial-balance` (`netTrialBalance`: each balance in one column). A location filter keeps that
     location's entries (each entry has one location, so the filtered books still balance).
   - Entry numbers (added after the slice): `journal_entries.entry_no`, sequential and gapless per business; existing
     entries numbered in posting order by migration 0060. A deferred trigger numbers each entry when its transaction
     commits, from `journal_counters` (one row per business), so the counter is locked only at the very end of a
     posting and adds no deadlock; numbers follow commit order, an insert cannot choose one, and a rolled-back entry
     takes none. The immutability trigger allows exactly that one change. HQ shows `journalRef(no)` = `JE-000123`; the
     journal search finds "JE-000123", "JE-123" or "123".
   - HQ `/finance` (opens the chart), `/finance/accounts`, `/finance/journal`, `/finance/journal/:id` (a read-only view in
     the `Journal entry` design; the manual form is slice 5), `/finance/ledger`, `/finance/trial-balance`, CSV at
     `/finance/export/journal|ledger|trial-balance`. Finance in the sidebar with `finance:view`. The books are the whole
     business's by default (a location select narrows them); the days are the selected location's.
5. **Manual entries and reversal**: `manualEntry` builder, change or delete from the entry screen (its
   opposite posts), audit of who did what. (First built with a second approver over $500 and a Reverse button; both
   replaced on 2026-12-26, decisions 11 and 13.)
   As built:
   - Permission `finance:approve` (business-wide like the others); owners and the bookkeeper role have it.
   - `@tably/ledger` `manual.ts`: `manualEntryProblem` (at least two lines, one side each, whole cents, active accounts of
     the business, **no system account** = new `LedgerError` code `SYSTEM_ACCOUNT`, balanced) and `manualEntry` (source
     `manual`, id = the request). Property test: any balanced set of lines on ordinary accounts posts.
   - `manual_entry_requests` (tenant table, migrations 0061 / 0062): the lines as typed (JSON) until the request posts,
     then `entry_id` (and `auto_reversal_entry_id`). Status draft → pending → posted | rejected | withdrawn (or draft →
     posted / withdrawn); who typed it and who decided, with names and times, stay on the row. A trigger keeps the
     requester, kind and business, refuses changes to the content once it left draft and any change once closed, and
     `tably_app` cannot delete. This row is the audit (`audit_log` needs a location).
   - API `routes/manual-entries.ts`: `GET|POST /businesses/:id/manual-entries`, `GET|PUT /manual-entries/:id` (PUT = drafts
     only, 409 `NOT_A_DRAFT`), `POST /manual-entries/:id/withdraw|approve|reject`.
     Typing and submitting need `finance:manage`; it posts at once, whatever the amount. Requests left `pending` by the
     old $500 rule post only when somebody with `finance:approve` approves them (the person who typed one may), and can
     be rejected or withdrawn. A draft may be unbalanced or half typed but never names a system account. Optional
     automatic reversal on a later day (accruals), posted with the entry.
   - Changing and deleting posted entries (2026-12-26, decision 13; migrations 0134 / 0135):
     `POST /journal-entries/:id/change|delete` instead of `/reverse`. The opposite is a request of kind `reversal` with
     `cancels` = `change` or `delete` and the reason in `note`; its `auto_reversal_entry_id` is the opposite of the
     entry's automatic reversal. The corrected entry's request has `corrects_entry_id`. 409 `NOT_MANUAL` for automatic
     entries and reversals, `ALREADY_CANCELLED` the second time, `REVERSAL_WAITING` while a reversal from before still
     waits for approval, `PERIOD_LOCKED`; 400 `BAD_DATE` before the entry. Entries reversed with the old button stay as
     they are (listed as before, "Reversed by").
   - Deviation: the location is one per entry (as each journal entry has one), not one per line as in the `Journal entry`
     design; an entry split across locations is typed as one entry per location.
   - HQ: `/finance/journal/new` (design `Journal entry`: date, reference, location, auto-reverse, lines, totals, balanced /
     out-of-balance banner; Save draft, Post journal; `?draft=` edits a draft),
     `/finance/manual/:id` (design `manual-entry`: status, who typed it, a banner while it waits for approval, lines, description, rules,
     Reject with a reason / Approve and post, Withdraw, Edit draft), "New journal" and the requests not posted yet on
     `/finance/journal`, Change (`/finance/journal/:id/change`, the same form with a reason) and
     Delete (reason, date, a tick) on `/finance/journal/:id` for manual entries, which then says Changed or Deleted with
     who, when, why and links. The journal has a "Show cancelled entries" switch, off by default. The period rule shows "No
     closed periods yet" until slice 8 (now whether the entry's day is open).
6. **Statements** (built): P&L (design; consolidated, by location, comparisons, % of sales, export) and balance sheet as of
   any date. Invariants 4 and 5 as property tests on generated ledgers.
   As built:
   - `@tably/ledger` `statements.ts` (pure): `profitAndLoss`, `balanceSheet`, `fiscalYearStart`, over each account's debit
     and credit totals per column. The layout comes from the account codes (4 revenue, 5 cost of sales, 6-7 operating
     expenses, 8-9 other); accounts sharing a `report_group` become one line. Invariants 4 and 5 are property tests.
   - There is no year-end closing entry, so **3100 Retained earnings was not added**: the balance sheet computes two equity
     lines, "Retained earnings" (results before the current fiscal year) and "Current year result".
   - Migration 0063: `businesses.fiscal_year_start_month` (1-12, default 1; on the **business**, the accounting entity, not
     the organisation as §6 says) and `locations.kind` (`venue` / `head_office`, one head office per business, fixed once
     made).
   - Head office: `assertVenue` (`apps/api/src/head-office.ts`, 409 `HEAD_OFFICE`) refuses tables, orders, drawers, device
     and Relay pairing, stock counts and purchase orders; waste and transfers are refused because it never has a first
     count. Supplier bills and manual entries work. Venues are listed first, and the pairing, transfer and Relay
     rollout lists leave it out.
   - API `routes/statements.ts` (`finance:view`, business-wide): `GET /businesses/:id/profit-loss?from&to&locationId&
compare=previous|year|none&by=period|location` and `GET /businesses/:id/balance-sheet?asOf&compareTo` (always
     consolidated). By location has a column per location, "Whole business" when entries have no location, and a total.
     `previous` for a span from the first of a month moves back whole months (Dec 1-21 with Nov 1-21), so costs posted
     on the first are in both; other spans use the same number of days before.
   - HQ `/finance/profit-loss` and `/finance/balance-sheet` (tabs, CSV at `/finance/export/profit-loss|balance-sheet`; lines
     link to the general ledger), fiscal year in Settings, Kind when adding a location.
7. **Bank and clearing** (built): cash deposits (from closed shifts' cash; 1020 to 1100), card payouts typed in by hand with
   their fees (1010 to 1100 + 6400, through `SettlementSource`), the open items on each clearing account, a simple bank match screen (mark entries as cleared against
   a statement balance; no feed). Sales tax report by rate and period plus "Record payment"; tips payout from the drawer
   (payroll later). The Head office location and `fiscal_year_start_month` come with this slice or slice 6, whichever
   is first.
   As built:
   - **Drawer takings.** The plan had deposits take cash from 1020, but nothing put a closed drawer's cash there: it stayed
     in 1000 for good. Now closing a drawer (cloud or Relay) also posts `shiftTakingsEntry` (source `shift_takings`):
     counted cash less the float, 1000 to 1020 (the other way when it ends below its float). So 1000 is the open drawers'
     cash and a closed one leaves nothing there (property test), and 1020 is what waits for the bank. Migration 0065
     posts it for drawers closed before. This is what makes invariant 7 hold.
     Changed 2026-12-25: a drawer below its float took from 1020 also when nothing waited there, so "cash waiting to be
     deposited" went below zero. Now it takes only what waits; the rest stays short in 1000 until the next close at the
     location makes it good (`drawerHandover`). Entries posted before are left as they are.
   - `@tably/ledger` `bank.ts`: `shiftTakingsEntry`, `depositEntry`, `cardSettlementEntry`, `salesTaxPaymentEntry`,
     `tipPayoutEntry`, and `openDays` (which days card clearing still waits for, oldest paid first). `@tably/domain`
     `bank.ts`: schemas, `earnedTips`, month and week helpers.
   - Tables (migrations 0064 / 0065): `bank_deposits`, `card_settlements`, `tax_payments`, `tip_payouts`: a row never
     changes and is never deleted; a mistake is **undone** once (`POST /<record>/:id/undo` with a reason: the entry is
     reversed today, the row keeps who and why). `bank_statements` + `bank_statement_lines`. New account **6400 Card
     processing fees**; **2400 Wages payable** waits for payroll.
   - A card payout is recorded **per location** (the plan said per business), so every fee lands in a location's P&L; a
     processor that pays several locations at once is typed as one payout each. Sales tax payments belong to no
     location (one return covers all).
   - API `routes/bank.ts` (`finance:view` / `finance:manage`, business-wide): `GET /businesses/:id/bank`, `POST
/businesses/:id/card-settlements|bank-deposits|tax-payments|bank-statements`, `GET /businesses/:id/bank-match|
sales-tax?month=`, `DELETE /bank-statements/:id` (the newest only), `GET /locations/:id/tips`, `POST
/locations/:id/tip-payouts`. Nothing takes more than the books hold (409 `MORE_THAN_HELD`), a drawer is deposited
     once, dates are never in the future; everything queues on one advisory lock per business.
   - Matching: the last matched balance plus the lines of 1100 ticked must equal the statement's closing balance.
   - Sales tax: per rate and location from the bills and refunds of the month, compared with what they posted to 2100.
   - Tips are owed to who took the payment; a refunded tip comes off them, not off who gave the refund. People's
     balances add up to 2200 at the location. Paid from the open drawer (a paid-out on its count, through
     `payFromDrawer` in `drawer.ts`, shared with supplier payments) or, **added to the plan**, by bank transfer: a drawer
     on a Relay cannot pay from HQ.
   - HQ `/finance/bank`, `/finance/bank/match`, `/finance/sales-tax` (CSV), `/finance/tips` (`MoneyTabs`), reached from the
     "Bank, tax & tips" tab. e2e `bank.spec.ts` trades at a location of its own and removes it.
8. **Period close and exports** (built): `accounting_periods`, lock trigger (invariant 6), the late-event rule of §8,
   "Posted after close" on the month-end report, accountant export (**QuickBooks Online** journal import file first, plus
   a plain journal CSV for any other software; Xero later), scheduled e-mails of any report (`report_schedules`, a
   BullMQ repeatable job, members only as recipients, sent through `Mailer` / Resend; CSV attached and a link to HQ).
   As built:
   - `accounting_periods` (migrations 0066 / 0067): one row per lock of a month (who, when, the warnings still open);
     unlocking fills `unlocked_*` once, so the rows are the audit. A lock covers every earlier day. Only a month that is
     over at every location can be locked, only the newest lock can be unlocked. Both need `finance:close` for the whole
     business (decision 7; decision 4 said organisation-wide). Owners and the bookkeeper role have it.
   - Posting: `openDayFor` (`ledger/periods.ts`), called by every `LedgerService.postInTx`. In a locked month, what the POS,
     the Relay and their stock post (`order`, `refund`, `cash_movement`, `shift_close`, `shift_takings`, `stock_sale`,
     `stock_shortfall`) moves to the first open day with `journal_entries.late_of` and "(late, for ...)" in the description;
     anything a person dated is refused (409 `PERIOD_LOCKED`). The trigger `journal_entries_period_open` holds the same line
     in the database (invariant 6). Postings share an advisory lock per business until they commit and locking takes it
     exclusively, so a month never closes under an entry on its way in.
   - Reports follow the books: a late sale is in the sales summary of the day it **posted** (as built in slice 1), not of the
     day it happened as §8 says; the month end lists it under both months.
   - API `routes/month-end.ts`: `GET /businesses/:id/month-end?month=` (checklist, late entries, the month in short, locks),
     `POST /businesses/:id/period-locks`, `POST /period-locks/:id/unlock`, `GET /businesses/:id/journal-export?month=`.
   - Exports (`@tably/domain` `accountant-export.ts`): **QuickBooks Online** journals, one per day and location with a net line
     per account (a month of single sales would be thousands), split into files of 1 000 rows that never cut a journal;
     and a plain CSV of every line. Not tried against a real QuickBooks company yet.
   - `report_schedules`: daily, weekly or monthly on the location's clock (`nextRun`, summer time included), covering a day, 7
     days or a month. The BullMQ job `report-schedule` (every minute) claims a schedule before it sends, so none goes out
     twice. Each recipient's CSV is fetched through the API's own route with that person's rights (decision 8). HQ and
     the mail build the same CSV (`report-csv.ts`, `statement-lines.ts` moved to `@tably/domain`).
   - `mail.ts`: `Mailer`, `ResendMailer` with `RESEND_API_KEY` + `MAIL_FROM`, else `LogMailer` (nothing is sent). Links use `HQ_URL`.
   - HQ `/finance/close` (design `month-end`) and the hub's Schedule dialog and Scheduled panel. Not built: schedules "after
     each count", and a P&L by location by e-mail.

Slices 1 to 3 are useful to an owner on their own; 4 to 8 are the bookkeeper's. 7 and 8 can swap.

## 11. Decisions

1. **Money reports read only the ledger** (§2). Operational reports read operations and must agree with it.
2. **Accrual basis**: sales on the day of sale, purchases on receipt (already so), expenses when billed. Cash basis is
   not offered in this phase.
3. **Reports by trading day and location**; consolidated = the sum of the business's locations, Head office included.
4. **Periods are months and lock forward only.** Unlocking needs `finance:close` org-wide and is audited; a late
   event never reopens a locked period (§8).
5. **Manual entries cannot touch system accounts** (inventory 1200-1220, tips 2200, card clearing 1010, cash in
   transit 1020): their balances belong to the flows that feed them, so reconciliation stays meaningful.
6. **Rollups are a cache**, like `stock_levels`: always rebuildable from the source tables, never the source of truth.
7. **Permissions** (answer 9): `reports:read` (sales and operations reports; the existing permission, which managers
   and owners already have, rather than a new `reports:view`) follows the membership's scope: a
   location manager sees only their own locations, and a business-wide one sees each location and the whole business.
   `finance:view` (statements, journal, ledger), `finance:manage` (accounts, manual entries, bank, tax, tips),
   `finance:approve` (decides the manual entries still waiting from the old $500 rule), `finance:edit_posted` and `finance:delete_posted`
   (change and delete posted manual entries) and `finance:close` (lock and unlock) need
   **business-wide** scope, like `menu:manage`: only finance roles see the whole business's books. Owners have all;
   managers keep `reports:read`; a new system role **Bookkeeper** gets the finance permissions but `finance:delete_posted`, and `reports:read`.
8. **Scheduled reports go to members only** (no free-form addresses), so a schedule cannot send a business's figures
   outside the organisation. Each recipient gets only what their own permissions allow.
9. **Tips are a liability until paid** (answer 7): 2200 Tips payable holds them; they leave through a drawer paid-out or,
   later, payroll. No tip pooling or distribution rules in this phase.
10. **Several tax rates** (answer 8): rates stay per item, through its tax category, as built in phase 1. The sales tax
    report lists every rate used in the period (net, tax), so several jurisdictions are several rates.
11. **Manual entries post at once, whatever the amount** (changed on 2026-12-26). Until then entries over $500 needed a
    second approver (answer 10); those still waiting never post by themselves: anyone with `finance:approve` approves or
    rejects them, the person who typed them too.
12. **Exports** (answer 1): QuickBooks Online's journal entry import first, a plain journal CSV for any other software;
    Xero later. No live sync.
13. **A posted manual entry can be changed or deleted, never rewritten** (2026-12-26): both post the opposite entry (and
    that of its automatic reversal) on the entry's own day by default, a change also a corrected entry. Everything stays
    in the general ledger, the exports and every total; only the journal page leaves cancelled entries out by default.
    Owners and bookkeepers change, only owners delete.

## 12. Questions and the answers (2026-12-21)

1. **Accounting software?** QuickBooks Online first, plus a plain CSV for any other software. Xero later.
2. **Card processor?** Payouts are typed in by hand for now, designed so a processor file import can be added later
   (`SettlementSource`, §6).
3. **Late events into a locked month?** Post on the next open day, linked to the original sale, and list it on the
   month-end report (§8).
4. **Scheduled e-mails?** Resend, behind an interface so it can be swapped (`Mailer`, §6). CSV attached and a link to
   HQ; no PDF in this phase.
5. **Fiscal year?** 1 January by default, changeable per organisation (§4).
6. **Costs not tied to a location?** A "Head office" location of the business (§4).
7. **Tips?** Held as a liability and paid out through the drawer, or payroll later; no tip pooling yet (decision 9).
8. **Several tax rates?** Yes, set per item as already built (decision 10).
9. **Report access?** Location managers see only their own locations' reports; only finance roles see the whole
   business (decision 7).
10. **Manual entry approval?** Entries over $500 needed a second approver; no longer since 2026-12-26 (decision 11).

## 13. Not in this phase

Payroll and wage costs from rota/timesheets (HR is its own phase), tip pooling, Xero export, a card
processor file import, bank feeds and automatic bank matching, two-way
accounting-system sync, budgets and forecasts, multi-currency, groups that consolidate several organisations, fixed
asset registers (depreciation is a manual entry), customer accounts / house credit (CRM).

Built since: the Export menu (CSV, Excel, PDF, Email schedule) on the report and finance pages; PDFs have no charts.
