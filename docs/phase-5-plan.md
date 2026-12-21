# Phase 5 plan: finance and reports

Status: **draft for review** (2026-12-21). No code yet. Open questions are in §12; the slices in §10 assume the
proposed answers.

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
- P&L **by location** uses `journal_entries.location_id`. Entries without a location (business-wide manual entries such
  as rent or insurance; every phase 1-4 posting already has one) appear in an "Unallocated" column; allocating them by a rule is an open question
  (§12).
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
| `card_settlements`      | business | Processor payout: gross, fees, net, period covered; posts Dr 1100 + Dr 6400 fees / Cr 1010.                                          |
| `tax_payments`          | business | Sales tax paid for a period: Dr 2100 / Cr 1100.                                                                                      |
| `tip_payouts`           | location | Tips paid to staff (cash from the drawer or with payroll): Dr 2200 / Cr 1000 or 2400.                                                |
| `daily_sales_rollups`   | location | Per trading day: net, tax, tips, refunds, covers, orders, by hour / category / item / staff (JSON columns).                          |
| `report_schedules`      | business | Which report, filters, cadence, recipients (members only), last sent.                                                                |
| `report_favourites`     | user     | Starred reports on the hub (per membership).                                                                                         |

New accounts, in `US_HOSPITALITY_CHART` and added to existing charts by a migration (like 0022 and 0037): **6400 Card
processing fees**, **2400 Wages payable** (tips paid with payroll) and **3100 Retained earnings** (year-end close).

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
- A late event whose day is **locked** posts on the **first open day** with the original day in the description and a
  link to the event; it never reopens the period. It is listed on a "Posted after close" report so the bookkeeper can
  see it (proposed; §12 question 3).
- Stock deductions follow their sale (phase 4), so they move with it.
- Rollups for the original day are rebuilt (operations reports stay true to when it happened; finance follows the
  ledger).

## 9. HQ screens and designs

Existing images (`docs/design/02 HQ (continue)`): `Reports – Hub`, `Reports – Sales summary`, `Finance – Chart of
accounts`, `Finance – Journal entry`, `Finance – Profit & loss`, `Finance – Balance sheet`. Missing, drawn in slice 0
like phase 4 did (`docs/design/05 finance/`): general ledger, trial balance, period close, bank (deposits and card
settlements), sales tax report and payment, tips payout, operations reports (covers, kitchen times, voids), schedule
dialog. US wording: the hub's "VAT return" becomes **Sales tax report**, "£" becomes "$".

Navigation: **Reports** (hub at `/reports`, the inventory reports from phase 4 move under it) and **Finance**
(`/finance/accounts`, `/finance/journal`, `/finance/pnl`, `/finance/balance-sheet`, `/finance/bank`,
`/finance/close`).

## 10. Slices (each its own commit, all checks green)

0. **Designs and decisions**: this document approved with the answers in §12; missing boards in
   `docs/design/05 finance/`, recorded in `docs/design-map.md`.
1. **Sales summary and the reports hub**: `/reports` (hub, favourites), `/reports/sales` (design `Reports – Sales
summary`: net, tax, tips, refunds, by hour, by category, by payment type), `salesSummary` in pos-core shared with
   the Z report, invariant 2 as a test and as a check in the reconciliation job. Computed on demand.
2. **Rollups and item / staff reports**: `daily_sales_rollups` built by a BullMQ job per location and day (on payment,
   on a Relay batch touching the day, nightly for safety), sales by item (units, revenue, mix), by staff, menu
   engineering (margin from recipe cost, phase 4). Invariant 3.
3. **Operations reports**: covers and table turns, kitchen times by station (from ticket bump times), voids and
   refunds with reasons and approvers.
4. **Chart of accounts and the journal**: `/finance/accounts` (add, rename, archive; `report_group`; system accounts
   locked), `/finance/journal` (search entries, entry detail with its source link), general ledger per account with
   a running balance, trial balance.
5. **Manual entries and reversal**: `manualEntry` builder, approval above a limit (`finance:approve`), reverse from
   the entry screen (`reverse()`), audit of who did what.
6. **Statements**: P&L (design; consolidated, by location, comparisons, % of sales, export) and balance sheet as of
   any date. Invariants 4 and 5 as property tests on generated ledgers.
7. **Bank and clearing**: cash deposits (from closed shifts' cash; 1020 to 1100), card settlements with fees (1010 to
   1100 + 6400), the open items on each clearing account, a simple bank match screen (mark entries as cleared against
   a statement balance; no feed). Sales tax report by rate and period plus "Record payment"; tips payout.
8. **Period close and exports**: `accounting_periods`, lock trigger (invariant 6), the late-event rule of §8,
   "Posted after close" list, accountant export (journal CSV; QuickBooks / Xero format per §12), scheduled e-mails of
   any report (`report_schedules`, a BullMQ repeatable job, members only as recipients).

Slices 1 to 3 are useful to an owner on their own; 4 to 8 are the bookkeeper's. 7 and 8 can swap.

## 11. Decisions (proposed)

1. **Money reports read only the ledger** (§2). Operational reports read operations and must agree with it.
2. **Accrual basis**: sales on the day of sale, purchases on receipt (already so), expenses when billed. Cash basis is
   not offered in this phase.
3. **Reports by trading day and location**; consolidated = the sum of the business's locations plus unallocated.
4. **Periods are months and lock forward only.** Unlocking needs `finance:close` org-wide and is audited; a late
   event never reopens a locked period (§8).
5. **Manual entries cannot touch system accounts** (inventory 1200-1220, tips 2200, card clearing 1010, cash in
   transit 1020): their balances belong to the flows that feed them, so reconciliation stays meaningful.
6. **Rollups are a cache**, like `stock_levels`: always rebuildable from the source tables, never the source of truth.
7. **Permissions**: `reports:view` (sales and operations), `finance:view` (statements, journal), `finance:manage`
   (accounts, manual entries, bank, tax, tips), `finance:approve` (manual entries over the limit), `finance:close`
   (lock and unlock). Owners have all; managers get `reports:view`.
8. **Scheduled reports go to members only** (no free-form addresses), so a schedule cannot send a business's figures
   outside the organisation.

## 12. Open questions

1. **Accounting software**: should the export target QuickBooks Online, Xero, both, or a generic CSV journal only? A
   live sync (API) is out of scope either way; which format does your bookkeeper use?
2. **Card processor**: is there one processor whose settlement report we should import (file format), or is a typed
   settlement (gross, fees, net) enough for now?
3. **Late events into a locked month**: post on the first open day (proposed), or hold them for a bookkeeper to
   release?
4. **Fiscal year**: calendar year for everyone, or a start month per business?
5. **Unallocated costs in P&L by location**: leave them unallocated (proposed), or split by a rule (sales share,
   fixed percentages)?
6. **Tips**: are tips paid out in cash from the drawer, with payroll, or both? Is tip pooling needed in this phase?
7. **Sales tax**: one rate per business today. Do any venues need several jurisdictions (city / county / state) on
   one report, or is one rate per location enough?
8. **Report access for location managers**: may a location-scoped manager see the P&L of their own location, or only
   sales and operations reports?
9. **Scheduled e-mails**: which sending service may we use (this needs an outside provider and a sender domain), and
   is PDF needed or are CSV and a link to HQ enough?
10. **Manual entry approval limit**: a fixed amount (proposed $1,000) or a per-business setting?

## 13. Not in this phase

Payroll and wage costs from rota/timesheets (HR is its own phase), bank feeds and automatic bank matching, two-way
accounting-system sync, budgets and forecasts, multi-currency, groups that consolidate several organisations, fixed
asset registers (depreciation is a manual entry), customer accounts / house credit (CRM).
