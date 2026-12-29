# Sidebar gap list: Rayso against Tably HQ

Every page in the Rayso sidebar report (Dec 23, 2026: 11 modules, 119 pages) and where Tably stands on Dec 25, 2026.
The report shows menus only, not the screens behind them, so a page is judged by its name and address. Nothing here is
built because of this list; it is for choosing what comes next.

- **Built**: Tably does this job, on an HQ page or where noted on another app.
- **Partly built**: some of it works; the note says what is missing.
- **Missing**: Tably does not do this yet and a restaurant could want it.
- **Not needed**: outside the product as decided so far (US dollars, US sales tax, restaurants, cafes and bars).

| Module               | Pages   | Built  | Partly built | Missing | Not needed |
| -------------------- | ------- | ------ | ------------ | ------- | ---------- |
| Overview             | 3       | 2      | 0            | 1       | 0          |
| Restaurant           | 30      | 20     | 5            | 4       | 1          |
| Storefront           | 3       | 0      | 2            | 1       | 0          |
| Inventory            | 11      | 10     | 0            | 0       | 1          |
| Events & Experiences | 2       | 0      | 0            | 0       | 2          |
| CRM & Loyalty        | 5       | 3      | 0            | 2       | 0          |
| Services             | 2       | 0      | 0            | 0       | 2          |
| Finance              | 37      | 23     | 2            | 2       | 10         |
| Human Resources      | 8       | 8      | 0            | 0       | 0          |
| Customer App         | 4       | 0      | 0            | 0       | 4          |
| Settings             | 14      | 8      | 2            | 2       | 2          |
| **Total**            | **119** | **74** | **11**       | **12**  | **22**     |

## Overview

| Rayso page  | Rayso address | Status  | Tably page | Note                                                                                |
| ----------- | ------------- | ------- | ---------- | ----------------------------------------------------------------------------------- |
| Live Shifts | `shifts/live` | Built   | `/shifts`  | Open drawers and past shifts, to look at; clocked-in staff are on `/staff` (On now) |
| Messages    | `inbox`       | Missing | —          |                                                                                     |
| Reports     | `reports`     | Built   | `/reports` |                                                                                     |

## Restaurant

| Rayso page                           | Rayso address                        | Status       | Tably page                          | Note                                                                                                   |
| ------------------------------------ | ------------------------------------ | ------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Live Monitor                         | `restaurant/live-monitor`            | Built        | `/floor`                            | At a Relay location HQ only looks: no moving tables                                                    |
| Orders List                          | `restaurant/orders`                  | Built        | `/orders`                           | Every order with filters; one opens in the side panel. Online orders to answer are on `/online-orders` |
| Audit Inbox                          | `restaurant/orders/audit`            | Built        | `/orders/audit`                     | Voids, refunds, sync problems and staff-access flags, signed off by a manager who did not do them      |
| Tables                               | `restaurant/tables`                  | Built        | `/tables`                           | Areas are the names tables carry; an area has at least one table                                       |
| Menu Management › Menu Items         | `restaurant/menus`                   | Built        | `/menu`                             |                                                                                                        |
| Menu Management › Modifier Groups    | `restaurant/menus/modifiers`         | Built        | `/menu/modifiers`                   |                                                                                                        |
| Menu Management › Promotions         | `restaurant/menus/promotions`        | Partly built | `/menu/discounts`                   | Staff discounts are built; happy hour, promo codes and set menus are not: `promotions-plan.md`         |
| Menu Management › Section Pricing    | `restaurant/menus/section-pricing`   | Missing      | —                                   | The API can set a price per location, not per section; no page for either                              |
| Menu Management › BOM Studio         | `restaurant/bom-studio`              | Built        | `/recipes/:kind/:id`                | Opened from a menu item or a prepared stock item                                                       |
| Menu Management › Price Optimization | `restaurant/menu/price-optimization` | Partly built | `/reports/sales/items`              | Margin and menu class per item; no suggested prices                                                    |
| Menu Bulk Edit                       | `restaurant/menus/bulk`              | Built        | `/menu/bulk`                        | Prices, tax, stations and what is on sale, with a preview                                              |
| Item Availability                    | `restaurant/item-availability`       | Built        | `/menu/availability`                | Per location; the kitchen display can do it too                                                        |
| Recipe Changes                       | `restaurant/recipe-changes`          | Built        | `/recipes/changes`                  |                                                                                                        |
| QR Codes                             | `restaurant/marketing/qr-codes`      | Built        | `/qr-codes`                         | One per location and table; a table's takes orders while Table orders is on                            |
| Kitchen › Kitchen Display            | `restaurant/kds`                     | Built        | Kitchen display app (`/kds/`)       | A paired screen, not an HQ page                                                                        |
| Kitchen › Kitchen Management         | `restaurant/settings/kitchens`       | Built        | `/menu/setup`                       | Stations and courses                                                                                   |
| Settings › General                   | `restaurant/settings/general`        | Partly built | `/locations`, `/settings`           | Names, time zone and day rollover; no POS options                                                      |
| Settings › Security                  | `restaurant/settings/security`       | Partly built | `/staff`                            | PINs, unlock and manager approval work; their rules are fixed                                          |
| Settings › Preset Notes              | `settings/pos/preset-notes`          | Missing      | —                                   | Notes are typed; void, refund and free-item reasons have presets, fixed in the app                     |
| Settings › Order Flags               | `settings/pos/order-flags`           | Missing      | —                                   |                                                                                                        |
| Settings › KPI Targets               | `settings/restaurant-kpis`           | Partly built | `/locations/:id/labour`             | Labour % target only; kitchen times are fixed                                                          |
| Sales Report                         | `reports/restaurant/sales`           | Built        | `/reports/sales`                    |                                                                                                        |
| Sales Analytics                      | `reports/restaurant/sales-analytics` | Built        | `/reports/sales`                    | By day, hour, category and channel, against the previous period                                        |
| Revenue by Section                   | `reports/restaurant/section-revenue` | Built        | `/reports/sales/sections`           | By the area saved on each order                                                                        |
| Modifier Sales                       | `reports/restaurant/modifier-sales`  | Built        | `/reports/sales/modifiers`          |                                                                                                        |
| Timed Usage                          | `reports/restaurant/timed-usage`     | Not needed   | —                                   | Read as tables charged by the hour, which Tably does not sell. Check if that is wrong                  |
| Sold-Out Items                       | `reports/restaurant/sold-out`        | Missing      | —                                   |                                                                                                        |
| Table Order Requests                 | `reports/restaurant/table-orders`    | Built        | `/reports/operations/table-orders`  | Who answered, the result and how fast; answered on the terminal                                        |
| Payments                             | `reports/restaurant/payments`        | Built        | `/reports/payments`                 |                                                                                                        |
| Complimentary                        | `reports/restaurant/complimentary`   | Built        | `/reports/operations/complimentary` | By item, reason and staff member; given on the terminal                                                |

## Storefront

| Rayso page    | Rayso address         | Status       | Tably page                                    | Note                                                                     |
| ------------- | --------------------- | ------------ | --------------------------------------------- | ------------------------------------------------------------------------ |
| Overview      | `storefront`          | Partly built | `/locations/:id/storefront`, `/online-orders` | Status and orders; no dashboard                                          |
| Builder       | `storefront/builder`  | Partly built | `/locations/:id/storefront`                   | Name, text, address and hours; item photos come from the menu; no layout |
| Feedback Form | `storefront/feedback` | Missing      | —                                             |                                                                          |

## Inventory

| Rayso page             | Rayso address                                | Status     | Tably page                                            | Note                                                                                                       |
| ---------------------- | -------------------------------------------- | ---------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Dashboard              | `restaurant/inventory`                       | Built      | `/inventory/dashboard`                                | Stock value, low stock, orders on their way, bills owed                                                    |
| Items                  | `restaurant/inventory/items`                 | Built      | `/inventory`                                          |                                                                                                            |
| Categories             | `restaurant/inventory/categories`            | Built      | `/inventory/categories`                               | The business's own groups; the type (food, beverage, packaging) still decides the accounts                 |
| Suppliers              | `restaurant/inventory/suppliers`             | Built      | `/purchasing/suppliers`                               |                                                                                                            |
| Purchase Orders        | `restaurant/inventory/purchasing`            | Built      | `/purchasing`                                         |                                                                                                            |
| Locations              | `restaurant/inventory/locations`             | Built      | `/inventory/places`                                   | Storage places inside a venue, with their quantities; the storage area stays a text on the item            |
| Transfers              | `restaurant/inventory/transfers`             | Built      | `/inventory/transfers`                                | Between venues: from a stock item, one at a time. Inside a venue: Move stock on `/inventory/places`        |
| Inter-Company Receipts | `restaurant/inventory/receipts`              | Not needed | —                                                     | Stock moves between venues of one business. Needed only if a customer trades between two of its businesses |
| Cost health            | `reports/inventory/cost-health`              | Built      | `/reports/items-without-cost`, `/inventory/attention` |                                                                                                            |
| Daily Closing          | `restaurant/inventory/reports/daily-closing` | Built      | `/inventory/closing`                                  | One count per storage place and trading day                                                                |
| Purchasing Report      | `reports/inventory/purchasing`               | Built      | `/reports/purchasing`                                 | By supplier and by item                                                                                    |

## Events & Experiences

| Rayso page   | Rayso address                 | Status     | Tably page | Note                                    |
| ------------ | ----------------------------- | ---------- | ---------- | --------------------------------------- |
| Sales Report | `reports/events/sales-report` | Not needed | —          | Ticketed events are outside the product |
| Settings     | `events/settings`             | Not needed | —          | As above                                |

## CRM & Loyalty

| Rayso page         | Rayso address              | Status  | Tably page            | Note                                                                                    |
| ------------------ | -------------------------- | ------- | --------------------- | --------------------------------------------------------------------------------------- |
| Customer Directory | `crm/directory`            | Built   | `/customers`          | Added by staff with the person’s consent; guests of online orders are not copied in     |
| Customer Segments  | `crm/segments`             | Built   | `/customers/segments` | Saved groups by visits, spending and last visit, to look at and export; nothing is sent |
| Loyalty Settings   | `crm/loyalty/settings`     | Missing | —                     | Planned with mockups: `docs/loyalty-plan.md`                                            |
| Customer cards     | `crm/cards`                | Missing | —                     |                                                                                         |
| Credit Management  | `restaurant/guests-credit` | Built   | `/guest-credit`       | Limits, holds and payments; a bill goes on an account on the terminal                   |

## Services

| Rayso page      | Rayso address       | Status     | Tably page | Note                                         |
| --------------- | ------------------- | ---------- | ---------- | -------------------------------------------- |
| Overview        | `services`          | Not needed | —          | Selling services is outside a restaurant POS |
| Service Catalog | `settings/services` | Not needed | —          | As above                                     |

## Finance

| Rayso page                                         | Rayso address                            | Status       | Tably page                                             | Note                                                                                                 |
| -------------------------------------------------- | ---------------------------------------- | ------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| General Ledger › Journal Entries                   | `accounting/journal`                     | Built        | `/finance/journal`                                     |                                                                                                      |
| General Ledger › Quick Transfer                    | `accounting/transfer`                    | Built        | `/finance/transfer`                                    | Several accounts to one, balance sheet accounts only. Deposits and card payouts have their own forms |
| General Ledger › Chart of Accounts                 | `accounting/accounts`                    | Built        | `/finance/accounts`                                    |                                                                                                      |
| General Ledger › Posting accounts                  | `accounting/posting-accounts`            | Partly built | `/finance/accounts`                                    | Built-in accounts are marked but fixed; no page to change what posts where                           |
| General Ledger › Trial Balance                     | `accounting/trial-balance`               | Built        | `/finance/trial-balance`                               |                                                                                                      |
| General Ledger › Periods                           | `accounting/periods`                     | Built        | `/finance/close`                                       |                                                                                                      |
| General Ledger › Back-dated entries                | `accounting/backdated-entries`           | Partly built | `/finance/close`                                       | Sales that arrived late are listed per month; no list of entries dated back by hand                  |
| Payables › Supplier Bills                          | `accounting/bills`                       | Built        | `/purchasing/bills`                                    |                                                                                                      |
| Payables › New Bill                                | `accounting/bills/new`                   | Built        | `/purchasing/bills`                                    | From a delivery, or typed for supplies                                                               |
| Payables › AP Aging                                | `reports/financial/payables`             | Built        | `/reports/supplier-aging`                              | Not due, 1–30, 31–60, 61–90 and over 90 days late, on any day, compared with 2300                    |
| Payables › Expenses                                | `accounting/expenses`                    | Built        | `/finance/expenses`                                    | Everything on the expense accounts, cost of sales aside                                              |
| Payables › Record Expense                          | `accounting/expenses/new`                | Built        | `/finance/expenses`                                    | With a receipt photo; paid from the bank or the open drawer                                          |
| Receivables › Quotations                           | `accounting/quotations`                  | Built        | `/quotations`                                          | Accepted by the customer on a secret link; a yes makes a draft invoice                               |
| Receivables › Invoices                             | `accounting/invoices`                    | Built        | `/invoices`                                            | Typed, or for bills on an account; PDF, e-mail, credit notes. No monthly statements                  |
| Receivables › Customer Ledger                      | `reports/financial/customer-ledger`      | Built        | `/reports/customer-ledger`, `/customers/:id/statement` | Any days, compared with 1050; a statement to print                                                   |
| Receivables › Credit Balance                       | `reports/financial/credit-balance`       | Built        | `/guest-credit`                                        | By how late it is, compared with the books                                                           |
| Receivables › Employee A/R                         | `reports/financial/employee-ar`          | Not needed   | —                                                      | Decided 2026-12-24: no staff credit taken off wages                                                  |
| Receivables › Write-Off Register                   | `reports/financial/debt-writeoff`        | Built        | `/reports/write-offs`                                  | One person asks, another agrees; compared with 6600                                                  |
| Receivables › Receivable Alignment                 | `reports/financial/receivable-alignment` | Not needed   | —                                                      | Tably checks stock and sales against the ledger every hour; receivables would join that check        |
| Credit Transfers › Transfer Register               | `accounting/credit-transfers`            | Not needed   | —                                                      | Read as moving customer credit between accounts. Revisit with house credit                           |
| Credit Transfers › New Transfer                    | `accounting/credit-transfers/new`        | Not needed   | —                                                      | As above                                                                                             |
| Credit Transfers › Transfer Report                 | `reports/financial/credit-transfers`     | Not needed   | —                                                      | As above                                                                                             |
| Payments & Reconciliation › Payments               | `reports/financial/payments`             | Built        | `/reports/payments`                                    | Totals match the sales report                                                                        |
| Payments & Reconciliation › Banking & Cash-up      | `accounting/banking`                     | Built        | `/finance/bank`, `/finance/bank/match`                 | The drawer is counted on the terminal                                                                |
| Payments & Reconciliation › IC Settlement Clearing | `accounting/ic-settlement-clearing`      | Not needed   | —                                                      | No trade between businesses                                                                          |
| Payments & Reconciliation › Rayso Settlements      | `accounting/settlements`                 | Not needed   | —                                                      | Tably does not hold customers’ money; card machine payouts are on `/finance/bank`                    |
| Payments & Reconciliation › POS Clearing           | `reports/financial/pos-clearing`         | Built        | `/finance/bank`                                        | Card money not paid out yet, per location                                                            |
| Payments & Reconciliation › Cross-currency         | `accounting/cross-currency`              | Not needed   | —                                                      | US dollars only                                                                                      |
| Tax › Sales Tax Payable                            | `reports/financial/sales-tax`            | Built        | `/finance/sales-tax`                                   |                                                                                                      |
| Tax › Tax Remittances                              | `accounting/tax-remittances`             | Built        | `/finance/sales-tax`                                   | Record payment                                                                                       |
| Tax › Tax Withheld at Source                       | `accounting/tax-withheld`                | Not needed   | —                                                      | Not a US sales tax rule                                                                              |
| Tax › Withheld Tax Clearing                        | `accounting/withheld-tax-clearing`       | Not needed   | —                                                      | As above                                                                                             |
| Fixed Assets › Asset Register                      | `accounting/fixed-assets`                | Missing      | —                                                      | Left out of phase 5; depreciation is a manual entry                                                  |
| Financial Reports › P&L Statement                  | `reports/financial/pnl`                  | Built        | `/finance/profit-loss`                                 |                                                                                                      |
| Financial Reports › Balance Sheet                  | `reports/financial/balance-sheet`        | Built        | `/finance/balance-sheet`                               |                                                                                                      |
| Financial Reports › Cash Flow                      | `reports/financial/cashflow`             | Built        | `/finance/cash-flow`                                   | Direct method, by location, each line down to its entries                                            |
| Financial Reports › Sales Analysis                 | `reports/sales/analysis`                 | Built        | `/reports/sales/items`, `/reports/sales/staff`         |                                                                                                      |

## Human Resources

| Rayso page          | Rayso address       | Status | Tably page                                            | Note                                                                   |
| ------------------- | ------------------- | ------ | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| Employees           | `hr/directory`      | Built  | `/staff`                                              |                                                                        |
| Attendance          | `hr/attendance`     | Built  | `/timesheets`                                         | Clocking in is on the terminal                                         |
| Shifts & Roster     | `hr/roster`         | Built  | `/rota`                                               |                                                                        |
| Leave               | `hr/leave/requests` | Built  | `/leave`                                              | Staff also ask on the terminal                                         |
| Payroll             | `hr/payroll`        | Built  | `/payroll`                                            | Tably estimates gross pay; a payroll provider works out taxes and pays |
| Roles & Permissions | `hr/roles`          | Built  | `/staff/roles`                                        | The five stay as they are; owners copy one and choose what it may do   |
| Reports             | `hr/reports`        | Built  | `/reports/labour`                                     |                                                                        |
| Configuration       | `hr/configuration`  | Built  | `/staff/job-roles`, `/locations/:id/labour`, `/leave` | Job roles, overtime and breaks, leave policies                         |

## Customer App

| Rayso page                | Rayso address                 | Status     | Tably page | Note                                                  |
| ------------------------- | ----------------------------- | ---------- | ---------- | ----------------------------------------------------- |
| App Studio                | `settings/app-studio`         | Not needed | —          | No guest app: guests order on the storefront          |
| App Content               | `settings/app-studio/content` | Not needed | —          | As above                                              |
| Mobile App (locked)       | `settings/billing`            | Not needed | —          | As above                                              |
| Mobile Admin app (locked) | `settings/billing`            | Not needed | —          | HQ works in a phone’s browser, now with a mobile menu |

## Settings

| Rayso page        | Rayso address              | Status       | Tably page                                | Note                                                                     |
| ----------------- | -------------------------- | ------------ | ----------------------------------------- | ------------------------------------------------------------------------ |
| Company Settings  | `settings/company`         | Built        | `/settings`                               |                                                                          |
| Bill Print        | `settings/bill-print`      | Built        | `/settings/receipts`, `/devices/printers` | Logo, address, tax number, footer; printers                              |
| Document designs  | `settings/documents`       | Missing      | —                                         |                                                                          |
| Users & Roles     | `settings/roles`           | Built        | `/staff`, `/staff/roles`                  | As Roles & Permissions                                                   |
| User Profile      | `settings/profile`         | Built        | `/settings/profile`                       | Own name and password                                                    |
| Payment Methods   | `settings/payment-methods` | Partly built | Terminal: cash and card                   | Fixed; no page to add or switch off a method                             |
| Payment Providers | `settings/payments`        | Missing      | —                                         | Postponed: online card payments are switched off                         |
| SMS Credit        | `settings/sms`             | Not needed   | —                                         | Guests get e-mail                                                        |
| Debt Write-Off    | `settings/debt-writeoff`   | Built        | `/customers/:id`, `/reports/write-offs`   | Asked for by a manager, agreed to by an owner                            |
| Tax Settings      | `settings/tax`             | Built        | `/menu/setup`                             |                                                                          |
| Currency          | `settings/currency`        | Partly built | `/settings/second-currency`               | Money is in US dollars only; printed bills can show Somali shillings too |
| Time Zone         | `settings/timezone`        | Built        | `/locations`                              | Per location                                                             |
| Reference Numbers | `settings/references`      | Not needed   | —                                         | Orders, purchase orders and journal entries number themselves            |
| Devices           | `settings/devices`         | Built        | `/devices`                                |                                                                          |

## Tably pages Rayso’s menu does not have

Waste (`/inventory/waste`), Needs attention (`/inventory/attention`), Kitchen times (`/reports/operations/kitchen`), Covers &
table turns (`/reports/operations`), Tips (`/finance/tips`), General ledger (`/finance/ledger`), Relay sync, updates and
pairing (`/devices/sync`, `/devices/updates`, `/devices/relay`) and Plan & billing (`/settings/plan`).
