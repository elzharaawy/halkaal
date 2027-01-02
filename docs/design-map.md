# Design map

Every design image in `docs/design/`, the screen it shows, and where that screen lives in the code.
Before building or changing a screen, open its image here and follow it (see "Design source of truth"
in `CLAUDE.md`).

- **Tokens:** `docs/design/03 launch screens/tokens.json` is the source of truth for colours (light and
  dark), type scale, spacing, radius and sizes. `packages/ui/src/tokens.ts` mirrors it and
  `packages/ui/src/styles.css` mirrors that as `--tably-*` variables; `packages/ui/src/tokens.test.ts`
  fails if the three drift.
- **Money and tax:** the product is US dollars with sales tax added on top. Where an image shows `£`,
  `GBP` or `VAT`, build `$` and `Tax` (format with `formatMinor()`, rates with `formatRate()`).
- **Status:** _built_ = a route exists; _partly built_ = the route exists but some of what the image shows
  is not built yet; _planned_ = no route yet, with the phase or slice that brings it.
- Phases: phase 1 is the online POS in slices (1: HQ sign-in, locations, staff, devices; 2: menu;
  3: terminal orders; 4: kitchen display; 5: payments and shifts). Phase 2 adds the venue Relay
  (offline). Back-office modules (inventory, purchasing, finance, reports) come after; they are not
  scheduled yet and are marked "later".

## 00 design system

The component library. `packages/ui` implements it.

| Image                                                 | Shows                                                                                      | Implemented as (`packages/ui`)                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `color tokens.png`                                    | The 17 colour tokens, light and dark                                                       | `tokens.ts`, `styles.css` (Tailwind: `bg-surface`, `text-muted-foreground`, `bg-primary-soft`, ...)                   |
| `darkmode.png`                                        | Dark collection on a stat tile, pills, touch buttons and a kitchen ticket                  | `.dark` / `[data-theme="dark"]` in `styles.css`; the kitchen display is always dark                                   |
| `typography and buttons.png`                          | Type ramp; buttons 36px (back office) and 56px (touch): primary, outline, ghost, danger    | `text-caption` ... `text-amount-lg`; `Button` sizes `md` (36px) and `lg` (56px)                                       |
| `status pills - inputs ans selects - stat tiles .png` | Status pills (one meaning per colour), 40px inputs and selects with 13px labels, stat tile | `StatusPill`, `Badge`, `Input`, `Label`, `Select`, `StatTile`                                                         |
| `tabs - connection status and data table .png`        | HQ top bar, underline tabs, segmented control, connection status, table toolbar            | `TabNav`, `SegmentedControl`, `ConnectionStatus`; the top bar is in `apps/hq/app/routes/app-layout.tsx`               |
| `touch and inputs .png`                               | PIN pad (72px keys) and amount keypad                                                      | `PinPad` and `AmountPad` (payments)                                                                                   |
| `Navigation.png`                                      | Sidebar, nav items, location switcher card and menu, Relay card, user row                  | `Sidebar*`, `Avatar`, `BrandMark`; the switcher is in `app-layout.tsx`; the Relay card is `RelayCard` (Relay slice 5) |
| `datatable .png`                                      | Data table with selection, bulk-action bar, pills, right-aligned money, pagination         | `Table*` (selected rows: `data-state="selected"`); bulk bar and pagination come with the first list that needs them   |
| `icons .png`                                          | The Lucide icons used and their names                                                      | `lucide-react` (2px stroke, 16/18/20/24px)                                                                            |

## 01 HQ Portal + Relay (Figma)

| Image                              | Screen                                                                               | App and route                 | Status                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------- |
| `Dashboard.png`                    | Operations dashboard: sales tiles, sales by hour, Relay status, top items, low stock | HQ `/`                        | Built (December 2026), see "HQ Dashboard" below; compare with `Dashboard – built.png` beside it |
| `Live Monitor – Floor.png`         | Live floor monitor for managers                                                      | HQ `/floor`                   | Built (December 2026), see "HQ Live floor and Bulk edit" below                                  |
| `Menus – Bulk edit.png`            | Bulk price and availability edit across items                                        | HQ `/menu/bulk`               | Built (December 2026), see "HQ Live floor and Bulk edit" below                                  |
| `Menus – Menu builder.png`         | Menu builder: categories, item cards, edit-item panel                                | HQ `/menu`                    | Built (slice 2), restyled to this image                                                         |
| `Onboarding – Step 3 Location.png` | Sign-up wizard, step 3: first location                                               | HQ, planned                   | Planned: later (self-serve sign-up). Locations today: HQ `/locations`                           |
| `Orders – Detail sheet.png`        | Order detail side sheet                                                              | HQ, `?order=<id>` on any page | Built: opens over the page an order is named on (see below)                                     |

## 02 HQ (continue) (Figma)

Planned for later phases (back office); the chart of accounts and the journal entry view are built (phase 5 slice 4).

| Image                             | Screen                             | App and route                                                   | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | ---------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Finance – Balance sheet.png`     | Balance sheet report               | HQ `/finance/balance-sheet`                                     | Built (phase 5 slice 6): as of any date, compared with another; finance tabs added; two date fields instead of the "Compare to" button; the year's result is its own equity line                                                                                                                                                                                                                                                                                                                                    |
| `Finance – Chart of accounts.png` | Chart of accounts                  | HQ `/finance/accounts`                                          | Built (phase 5 slice 4): sections by type with totals instead of parent accounts (the chart has none); System / Archived pills; the side panel edits name and report group and archives; no Import; dollars, Sales tax                                                                                                                                                                                                                                                                                              |
| `Finance – Journal entry.png`     | Journal entry view / manual entry  | HQ `/finance/journal/:id` (view), `/finance/journal/new` (form) | Built (phase 5 slices 4 and 5): read-only view; Change and Delete for manual entries (since 2026-12-26, instead of Reverse), then a Changed / Deleted note with who, when, why and links; the journal hides cancelled entries behind a switch; entries are numbered per business (`JE-000123`). Form: date, reference, location **per entry** (deviation: the design has one per line), auto-reverse, lines, totals, balanced / out-of-balance banner, Save draft, Post journal (no approval step since 2026-12-26) |
| `Finance – Profit & loss.png`     | Profit and loss report             | HQ `/finance/profit-loss`                                       | Built (phase 5 slice 6): finance tabs, range chips, location and comparison selects added; By location is a select; "Net profit" (with "Operating profit" above it when there is other income or expense)                                                                                                                                                                                                                                                                                                           |
| `Inventory – Closing count.png`   | Stock count at close               | HQ, built                                                       | Replaced by `04 inventory`: `count-blind` / `count-review`                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Inventory – Stock levels.png`    | Stock levels                       | HQ, built                                                       | Replaced by `04 inventory`: `inventory-items`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Inventory – Transfers.png`       | Stock transfers between locations  | HQ, built                                                       | Built: Transfer button on `/inventory/:id`, the list on `/inventory/transfers` (see "Orders, Order audit" below)                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Menus – Recipe editor.png`       | Recipe and costing for a menu item | HQ, built                                                       | Replaced by `04 inventory`: `recipe`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Purchasing – Goods receipt.png`  | Goods received against an order    | HQ, built                                                       | Replaced by `04 inventory`: `receive-goods`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Purchasing – Purchase order.png` | Purchase order                     | HQ, built                                                       | Replaced by `04 inventory`: `purchase-order-detail`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Purchasing – Supplier bill.png`  | Supplier bill                      | HQ `/purchasing/bills`                                          | Partly built (phase 4 slice 3): a list with Pay, Credit and a bill for supplies; no page for one bill                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Reports – Hub.png`               | Reports index                      | HQ, built                                                       | Replaced by `05 finance/reports-hub`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Reports – Sales summary.png`     | Sales summary report               | HQ, built                                                       | Replaced by `05 finance/sales-summary`; its Export menu is built (`ExportMenu`) on every report and finance page                                                                                                                                                                                                                                                                                                                                                                                                    |

## 03 launch screens (HTML source in `source/`, tokens in `tokens.json`)

| Image (`screens/`)                  | Source HTML        | Screen                                                         | App and route                            | Status                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | ------------------ | -------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `terminal-01-pin-login.png`         | `Main.dc.html`     | Staff sign-in: who is signing in, PIN (4 to 6 digits)          | Terminal `/terminal/` (signed out)       | Built (slice 1/3), restyled                                                                                                                                                                                                                                                                            |
| `terminal-02-floor-plan.png`        | `Floor.dc.html`    | Floor plan with areas, table states, My tables, offline banner | Terminal, floor view                     | Built (slice 3), restyled                                                                                                                                                                                                                                                                              |
| `terminal-03-order.png`             | `Order.dc.html`    | Order screen: lines, totals, category pills, item grid         | Terminal, order view                     | Built (slice 3), restyled                                                                                                                                                                                                                                                                              |
| `terminal-04-modifier-picker.png`   | `Modifier.dc.html` | Modifier picker modal                                          | Terminal, order view (dialog)            | Built (slice 3), restyled                                                                                                                                                                                                                                                                              |
| `terminal-05-split-bill.png`        | `Split.dc.html`    | Split the bill                                                 | Terminal, Split bill (order)             | Built (slice 5)                                                                                                                                                                                                                                                                                        |
| `terminal-06-payment.png`           | `Payment.dc.html`  | Take payment                                                   | Terminal, Pay (order / split)            | Built (slice 5)                                                                                                                                                                                                                                                                                        |
| `terminal-07-manager-override.png`  | `Override.dc.html` | Manager PIN override for a restricted action                   | Terminal, void / refund dialogs          | Built (voids and refunds)                                                                                                                                                                                                                                                                              |
| `terminal-08-close-shift.png`       | `Shift.dc.html`    | Close shift / cash up                                          | Terminal, Cash drawer > Close            | Built (shifts)                                                                                                                                                                                                                                                                                         |
| `kitchen-display.png`               | `Kitchen.dc.html`  | Kitchen display: station filters, tickets with timers, bump    | KDS `/kds/`                              | Built (slice 4)                                                                                                                                                                                                                                                                                        |
| `relay-console-overview.png`        | `Relay.dc.html`    | Relay console overview (on the venue PC)                       | Relay `/console/` (`apps/relay-console`) | Partly built: shell, pairing code, paired summary (slice 2), HQ data tile (slice 3), Terminals page with tablet QR pairing (Relay slice 4); overview tiles, sync queue, On this network and Retry sync now (Relay slice 5); Test print, Printers tile and printer rows, Printing page (Relay printing) |
| `hq-devices.png`                    | `Devices.dc.html`  | Devices: counts, filters, device table                         | HQ `/devices`                            | Built (slice 1), restyled; Relays added (Relay slice 2); a tablet at a venue with a Relay says "On the Relay", not offline; printers with their status (HQ `/devices/printers`)                                                                                                                        |
| `hq-relay-pairing.png`              | `Pairing.dc.html`  | Pair a Relay: steps, 6-character code, network check           | HQ `/devices/relay`                      | Built (Relay slice 2). Terminals and kitchen screens still pair with a 6-digit code in a dialog                                                                                                                                                                                                        |
| `hq-settings-taxes-currency.png`    | `Taxes.dc.html`    | Settings › Taxes & currency                                    | HQ `/settings`                           | Built, restyled (tax rates are edited in Menu › Categories & tax; the default rate is chosen here)                                                                                                                                                                                                     |
| `hq-settings-roles-permissions.png` | `Roles.dc.html`    | Settings › Roles & permissions matrix                          | HQ `/staff/roles`                        | built differently: `/staff/roles`, a list with a dialog                                                                                                                                                                                                                                                |

Built screens with no image: HQ sign-in (`/login`), HQ locations (`/locations`, shown as a Settings tab as
the image tabs suggest), HQ staff (`/staff`), menu modifiers (`/menu/modifiers`), menu categories and tax
(`/menu/setup`, with the account each category sells to) and terminal pairing. They use the same shell and components.

## Built screens compared with their images (December 2026)

What differed, and what was done. "Kept" items are deliberate; "Later" items wait for the feature.

**Everywhere**

- Tokens did not match: `background` and `surface` were swapped (white page, grey cards), danger and
  info were darker, dark mode had different greys and a dark-teal primary, radius was 4/8/8. Fixed:
  tokens now equal `tokens.json`, cards and inputs are `surface` on a `background` page.
- Status pills used 15% tints; the design uses the `*-soft` tokens. Fixed.
- Table headers were uppercase, bold and small; the design uses 13px regular muted text on a light
  header row. Fixed.
- Buttons were 40px; the design uses 36px for HQ and 56px for touch. Fixed (`md` / `lg`).
- Modals had a black 50% overlay and a soft shadow; the design uses the slate scrim, the modal shadow,
  a 12px radius, a header rule and a footer rule. Fixed.
- Times were en-GB; the product is en-US with 24-hour clocks as in the images. Fixed.
- Kept: money shows `$` everywhere, including order lines (the terminal image shows bare `25.00` on
  lines); the design system says money always shows its currency.

**HQ shell** (`Navigation.png`, `Dashboard.png`)

- Sidebar was 240px, grey, with "Tably HQ" text and the location switcher in the top bar. Fixed: 256px
  white sidebar, `T` mark, "Tably HQ", the location switcher card under it, 40px nav items with 20px
  icons, user row with sign-out at the bottom.
- Top bar had only the switchers; the design shows the section and page title. Fixed: each route's
  `handle` gives the breadcrumb and title; the avatar sits at the right.
- Nav labels: "Overview" and "Menu" became "Operations" and "Menus"; Locations moved under Settings as a
  tab, as in the settings images. Staff stays in the nav (HR is not designed yet).
- Relay card (Relay slice 5, `apps/hq/app/components/relay-status.tsx`): above the user row for the selected
  location when it has a Relay: "Relay", a pill (Synced / N pending / Offline / Needs attention) and a detail line
  (tablets · kitchen screens · last sync, or what to look at). No printers count until printing exists. The top bar
  shows the pill ("All locations synced", "N Relays offline", "Camden High St needs attention"), linking to
  Relay sync when changes are held. Both poll `/relay-status` (HQ resource route over `GET /relays/status`) every 15 s.
- The sidebar's structure was rebuilt after a study of another product's menu (`docs/sidebar-gap-list.md`); colours, names and
  icons stay Tably's. Differences from `Navigation.png`: modules open one at a time (up to 3 levels), page search and
  favourites on top, live counts, a lock on pages outside the plan (the page then opens
  as an upgrade page, or to view and export what is kept there), and below 1024px the sidebar is a panel behind a menu
  button. Pictures of the built sidebar: `docs/design/08 sidebar/` (taken by `e2e/sidebar.spec.ts` with `SIDEBAR_SHOTS`).
- Pages without a design of their own, built from the shell's parts: **Tables** (`/tables`: area tabs, a floor drawn like
  `terminal` floor plan with tables to drag or move with the arrow keys, the list beside it), **Item availability**
  (`/menu/availability`, a tab of the menu builder) and **Your profile** (`/settings/profile`, a tab of Settings, also behind
  the name at the foot of the sidebar). Pictures beside the sidebar's (`e2e/floor-setup.spec.ts`).
- **HQ Live floor and Bulk edit** (`Live Monitor – Floor.png`, `Menus – Bulk edit.png`; pictures in `08 sidebar/`, from `e2e/live-floor.spec.ts`).
  Live floor: summary line, areas with "All", legend, tables, the picked table's panel, Move and Open order (the order panel).
  Differences: a line the kitchen screen has finished reads "Ready" (nobody records serving it); no kitchen pass or bar
  drawing (Tably has no such objects); with "All" each area has its own floor; at a Relay location Move is off, because
  only the Relay may change its orders. Bulk edit: the amber bar, search, category, columns, cells that turn amber.
  Differences: "Preview changes" and a dialog of every change before it is saved; no "Menu" filter (one menu per
  business); a "Standard price" column beside each location's (an empty location price follows it); "On sale" is per
  location; the ticked rows get one bar to change a column of all of them (12.50, +5%, -0.50, a tax, a station).
- **Live shifts** (`/shifts`), **Expenses** (`/finance/expenses`, a finance tab) and **Payments** (`/reports/payments`, a tab of
  the sales reports) have no design either: built from the finance and report pages' own bars, tiles and tables. Pictures in
  the same folder (`e2e/money-lists.spec.ts`).
- **Orders, Order audit, Transfers, Recipe changes** (`/orders`, `/orders/audit`, `/inventory/transfers`, `/recipes/changes`) and the
  reports **Revenue by section, Modifier sales, Purchasing spend, Items without a cost** have no design except
  `Inventory – Transfers.png`: built from the existing tables, tiles and report bars. Pictures in the same folder
  (`e2e/order-lists.spec.ts`). Differences from the Transfers image: no reference number and no status, because a Tably transfer
  is one stock item and arrives at once.
- **Complimentary** (`/reports/operations/complimentary`, a tab of the operations reports) and **QR codes** (`/qr-codes`) have
  no design: the report bar with tiles, three totals and a table; a page of printable cards. On the terminal, "Give free" and
  the expense step of Cash out reuse the manager approval dialog (`terminal-07`). Pictures in the same folder
  (`e2e/complimentary.spec.ts`, `e2e/storefront.spec.ts`).
- **Refused manager PIN** (a PIN given offline that the Relay refused) has no design: a danger banner on every HQ page with the
  amount, table, staff member and "Mark as seen", and a red bar under the terminal's top bar with "Manager has seen it" (asks a
  manager's PIN). Pictures: `pin-refused-hq.png`, `pin-refused.png` in the same folder (`e2e/relay-offline.spec.ts`).
- The top bar was built again from `14 update design` (see there): sidebar button, search, trading day, full screen, account menu.
- The bell and `/notifications` came with `14 update design` (see there).

**HQ Dashboard** (`Dashboard.png`, `/`; built as `Dashboard – built.png`)

- Matches: the day line with "trading since", Today / Week / Month / Custom and Export, four tiles, Sales by hour with bars, the
  dashed line of last week and "Now 14:06", Relay status with its warning, Top items, Low stock with Reorder.
- Differs on purpose: dollars and "before tax"; the current sidebar. (The search for orders and guests came with `14 update design`.)
- The comparison stops at the same time of day (a line under the title says so); what last week still brought after it is a
  lighter line. "Average bill" is per bill, as in the sales report, not per cover. The tiles' lines are the last 14 full days;
  Open tables has a bar instead (its past is not kept). "Share" bars are against the best seller. Relays show "synced 12s
  ago"; printers are only known on the Relay. Week is the last 7 days, like the sales report's chip.
- Not in the image: a banner while the location's Relay is offline (its last sync), "Closed today" (from the storefront's
  opening hours), "No sales yet", and Getting started until the first sale. Pictures: `dashboard-*.png` in `08 sidebar`
  (`e2e/dashboard.spec.ts`).

**HQ sign-in** (no image): restyled with the shell's brand mark and tokens.

**HQ Devices** (`hq-devices.png`)

- Was a plain table. Fixed: description and "Pair a device" on one line, stat tiles (Terminals, Kitchen
  screens, with how many are online), filter chips, device column with icon and type, status pill and
  "Last seen". The API now records when a device last called in, so "Online" is real.
- Printers have their tile, filter and rows as in the image. **Printers** (`/devices/printers`, no image of its own; picture
  `08 sidebar/printers.png`, `printer-add.png`): what each prints, paper, status, Test print, Edit, Remove, Add a printer.
- **Revoke** asks first and says when the device stops; under "Revoked" the row says so until it has (`lib/devices.ts`): "Stops within a minute", "Keeps working
  until the Relay is back online", "May keep working: the Relay needs an update". The device itself says "This tablet was revoked in HQ" above its pairing
  screen (`UnpairedNotice`, `@tably/ui`; terminal and kitchen screen). No image of either.
- Later: the "Detail" column (signed-in staff, stations).

**HQ Order panel** (`Orders – Detail sheet.png`; built pictures `08 sidebar/order-panel*.png`)

- Matches: right-hand sheet, number, place, table, covers, server and status pill, tabs Timeline / Items / Payments / Audit,
  the timeline's round icons and times, "Balance due" at the foot (Total once closed).
- Opens from the order numbers in Payments, Voids and refunds, Complimentary, Online orders, stock Needs attention and a
  sale's journal entry; the address carries it, so it can be sent to someone, who sees what their own role allows.
- Differs: no Reprint, Refund or "Open on terminal" buttons (HQ only looks; money is handled where the drawer is); no
  "Synced to cloud", "Bill printed" or tablet names (not kept). "Discounts: None" when a bill has none.

**HQ Settings › Receipts** (`/settings/receipts`, no image; picture `08 sidebar/receipts.png`): logo, address, tax number and
footer, with a live preview made of the same `ReceiptPaper` the terminal shows.

**HQ Settings** (`hq-settings-taxes-currency.png`)

- Since 2027-01-02 one page for everything about tax and money, in this order: **Taxes** (rates, registration, price display), **Currency** (trading
  currency, then the second currency with its rate, rounding, "How it looks" and "Every rate"), **Business** (names). Somebody who may only type the
  rate sees the second currency alone.
- Was two cards. Fixed: Settings tabs, Tax rates table with rate, ledger account and Default pill,
  Price display, Currency (USD · US dollar, read-only) and Tax registration (Tax ID (EIN)); "Save
  changes" at the top right.
- Kept: ledger account is **2100** Sales tax payable (our chart); the image says 2200. Rounding shows
  "Per line, half-even" (what `computeTax()` does); the image says "half up". "Ledger currency" and
  "Number format" pickers are read-only facts (USD only). "Add rate" links to Menu › Categories & tax.
- Later: Suggested tips (payments), Filing, the Payments tab.

**HQ Menu builder** (`Menus – Menu builder.png`)

- Was one table per category with a slide-over editor. Fixed: three panes: categories with counts,
  item cards (image placeholder, name, price, station), and an "Edit item" panel.
- Photos: on the cards and in the edit panel (`08 sidebar/menu-photo.png`, `menu-photo-edit.png`).
- Later: draft and publish, menus (All-day), preview, course on items, and the dine-in /
  order-ahead / delivery switches.

**Terminal sign-in** (`terminal-01-pin-login.png`)

- Was a grid of name tiles and a PIN dialog. Fixed: "Who is signing in?" list and "Enter your
  PIN" pad side by side, 72px keys all bordered, top bar with business, location, device name,
  connection status and a "Locked" chip.
- Differs: PINs are 4 to 6 digits (the image shows 4), so the pad has a "Sign in" button under the keys, usable from the
  fourth digit (Enter too; the sixth digit signs in by itself), and a dot appears for the fifth and sixth.
- "On shift" pills: whoever is clocked in at the location (on a break too), read again every 30 s. The footnote says what is true today (the PIN is checked by
  the cloud API until the Relay arrives in phase 2).

**Terminal floor plan** (`terminal-02-floor-plan.png`)

- Was area buttons, uniform table boxes showing totals, and a takeaway list. Fixed: areas as a segmented
  control in the top bar, legend, tables coloured by state (Available, Seated, Ordered, Bill requested, Over 90 min),
  round two-seaters and wide large tables on a dotted floor, "My tables" with totals, "New takeaway", and
  tap-a-free-table then "Open table T3".
- Since phase 10 a busy table shows its name, the bill's total, and guests and minutes (`13 phase 10/floor-totals.png`); a long
  name or amount takes a smaller size, never below 13px. Free tables are as in the image.
- Replaced in January 2027 by the floor of `15 kitchen and terminal` (last section of this file).
- "Bill requested": set on the order screen ("Bill asked for", a toggle), taken back there or by adding an item; it wins
  over "Over 90 min". Offline banner text says what is true in phase 1 (orders
  need the internet until the Relay arrives).

**Terminal order screen** (`terminal-03-order.png`)

- Was menu on the left and the order on the right. Fixed: order panel on the left with back button,
  "Table 12 · 4 covers", order number, server and time, Open pill, lines with Sent / New / Void pills,
  totals with "Tax 8.875%", category pills and item cards with an image placeholder on the right.
- Photos: the item's own, cropped into the same place; the placeholder stays where there is none
  (`08 sidebar/terminal-photos.png`).
- Kept: Seat and Course pickers (not in the image, needed to fire courses), "Cancel order".
- Later: Hold. Split and Bill came with slice 5.
- Added in phase 10, not in the image: "Find an item" with the quantity pad in one row under the categories, and "Print bill"
  beside Discount and Split bill (`13 phase 10/order-search.png`, `order-print-bill.png`); "Move or hand over", and the notice on
  another waiter's protected bill (`13 phase 10/till-move-menu.png`, `till-protected.png`); how far the kitchen is with each item, Served,
  and the kitchen's question under an item it cannot make (`13 phase 10/till-ready.png`, `till-cant-make.png`).

**Terminal modifier picker** (`terminal-04-modifier-picker.png`)

- Was a row of buttons per group. Fixed: wide modal with "description · price · Station" line, group
  headings with Required / Optional pills, 56px option tiles in three columns with a check and price
  change, "Note to kitchen", a boxed quantity stepper, Cancel and "Add to order · $19.50".

**Kitchen display** (`kitchen-display.png`, built in slice 4; **replaced by the three lanes of `15 kitchen and terminal`**, at the end of this file)

- Matches: dark board, header with brand, "Kitchen" and location, station chips with counts, 10/15 min legend,
  Online pill and clock; tickets packed oldest first into columns, coloured by age (blue under 3 min, amber from
  10, red from 15) with a matching Bump button; struck-through void lines; red "! NUT ALLERGY" style notes;
  footer summary, "Recall last bumped" and "86 an item".
- Course headings use the business's course names (Menu › Categories & tax; default Starters, Mains, Desserts).
- Differs: only allergy notes are red, other notes are muted; "Online" means the API answered (no Relay yet). Notes with
  words like "allergy" are detected by text.
- Since phase 10 (`13 phase 10/kds-start.png`, `kds-items.png`), not in the image: a start page with a card per station and "Stations" to
  come back to it; an item is a button (Sent, Preparing, Ready) with its undo and "Can't make this" beside it.
- Later: "HOLD" courses and fire times, order-ahead collection times ("Web #A231"), bar tabs (phase 2+ and
  storefront ordering), the Relay pushing tickets instead of polling (phase 2).

**Terminal payment** (`terminal-06-payment.png`, built in slice 5)

- Matches: top bar with back and "Table 12 · Seat 2", Amount due card with Subtotal and "Tax 8.875%", Cash / Card
  tiles, Cash tendered display, Exact and next-note buttons, 72px amount keypad, green Change due, Complete payment.
- Differs: Card shows the steps for the separate card machine and an optional approval code (no card numbers), and a
  "Card approved" button. Cash less than the amount due takes a part payment ("Take $20.00 cash").
- Tip row: No tip / 15% / 18% / 20% / Custom as in the image, with each preset's amount under it; percentages are of
  the amount due (tax included). A custom tip opens a keypad dialog. Cash part payments are only allowed without a tip.
- Later: Mobile and House credit tiles,
  offline card payments through the Relay (phase 2). Offline, payments are
  disabled with a notice.

**Split bill** (`terminal-05-split-bill.png`, built in slice 5)

- Matches: "Split bill · $110.73", By seat / By item / Equal split, info banner with Add seat, seat columns with item
  rows, shared items as "(½)", Tax row, Pay seat N, paid seats with a Paid pill and "Card · 13:58".
- Differs: items move by tapping (item, then "Move here" on a seat, or "Share it"); no drag and drop. By item starts
  with two guests and every item shared. Equal split has a ways stepper and divides what is not already paid another
  way. Amounts show `$`. How a bill is split is kept on the terminal, not the server (paid parts are on the server).

**Receipt** (no image): the logo when there is one, business, legal name, address, tax ID, order and table, time, lines before tax, Subtotal,
Tax per rate, Total, payments with change and approval code, "Paid in full", the footer (set in HQ › Settings › Receipts); Print uses the browser's print (on a
Relay with a receipt printer, the bill goes to that printer and the screen says where).

**Manager approval** (`terminal-07-manager-override.png`, built with voids and refunds)

- Matches: lock badge, "Manager approval needed", "Void 1× Rigatoni alla vodka ($16.50) · already sent to kitchen",
  the six reasons with the chosen one in red, the manager's PIN pad ("Ana C. (Manager) PIN"), Cancel and a red
  "Approve void".
- Differs: the PIN is 4 to 6 digits; it stays on the pad's dots until the red button sends it.
- Differs: when several managers can sign in here, their names appear above the PIN pad to pick one. "Other" opens a
  text box. The design's note reads "Posted to the ledger as a reversal"; that is wrong for voids. Voids only happen
  on unpaid bills, and an order is not in the ledger until it is paid, so the void note says the void takes the item
  off the bill and posts nothing, and that it stays on record with the reason, requester and approver. Refunds of
  paid bills do post a reversing entry, so the refund dialog keeps the design's wording; paid outs and closing
  outside the tolerance show "Recorded with this reason, who asked and who approved".
  A manager who voids their own item sees the same dialog without the PIN pad.
- Later: "Held" lines and the Hold button (course firing).

**Closed bills and refunds** (no image): Closed bills on the floor lists today's paid bills; a bill opens the
refund screen (quantity per item, Select everything, cash or card, tips back on a full refund), which asks for a
reason and, for staff, a manager PIN. The receipt lists refunds in red with the reason and approver.

**Close shift** (`terminal-08-close-shift.png`, built with shifts)

- Matches: "Close shift · Drawer 1", Count the drawer with the blind-count note, $100 to 1¢ rows with − / count / +
  and the line total, Shift summary (Opened, Opening float, Cash sales, Cash refunds, Paid out (reason), Expected in
  drawer, Counted), the amber Over / short card with the $5.00 tolerance message, Card and other tenders, Recount and
  Close shift.
- Differs: the summary lines, expected amount and over/short appear only after "Submit count" (the count is blind,
  and the API does not send the expected cash before it); before that the card shows Opened, Opening float and the
  running Counted total. The count is saved: Recount, then "Submit recount", needs a manager's PIN (the expected
  amount has been seen), and once counted the drawer takes no more cash until it closes. Within the tolerance the card is
  green. Cash tips and paid in get their own lines. "Card and other tenders" shows Card (card machine, tips included)
  and Tips; there is no Mobile line (no mobile payments yet), and tips are not sent to payroll. Outside the tolerance a
  manager approves with their PIN (the override dialog).
- Also built (no image): the Cash drawer screen (open with a float, cash in / out with a reason, cash out needs a
  manager, X report: a manager only until the drawer is counted; a "Counted" pill and cash in / out off after the
  count) and the X / Z report, printed like a receipt: sales (net, tax per rate, gross, tips), payments by
  type, refunds, voids with reasons and approvers, and the drawer (float to over / short).
- Later: several drawers per location, an HQ shifts page
  (the HQ "Reports" images are for later reports).

**Pair a Relay** (`hq-relay-pairing.png`, built with Relay slice 2)

- Matches: "Devices / Pair a Relay" header, the four steps (Choose location, Install the Relay, Enter pairing code, Add
  tablets) with ticks and connecting lines, "Enter the code shown on the Relay" with the design's text, six code boxes
  (typing moves on, Backspace moves back, paste fills them), the blue certificate note, Back and Pair Relay, "Then add
  tablets" and "Network check" cards.
- Differs: steps 1 and 2 are real screens (pick the location, install instructions). A Name field and, when the location
  already has a Relay, a "replace it" checkbox sit under the code. The network check fills in after pairing, from what the
  Relay reported when it asked for its code (LAN address, latency to the cloud); "Static IP recommended" is always shown
  as advice (the Relay cannot tell DHCP from a reservation), and "Printer discovery" waits for printing. The QR code
  card has a QR icon: the real QR code is on the Relay console's Terminals page (Relay slice 4).
- Not in the design: under the "replace it" checkbox, a warning box says what the current Relay still holds as of its
  last sync (unsent changes, an open cash drawer with who opened it and the float); after a forced replacement the done
  step shows the same as "Left on <old Relay>" (plan §8.5). Grey when nothing is left, warning colours otherwise.
- Also built: Devices lists Relays (Relay tile, Relays filter, "Pair a Relay" button).

**Relay console** (`relay-console-overview.png`, partly built with Relay slice 2)

- Built: the shell (Tably Relay, location · RLY-xxxx, Overview item, version · uptime and address in the footer); unpaired,
  a "Pair this Relay" page with the 6-character code, a countdown to the next code and "On this network" (address for
  tablets, cloud online/offline); a "Can't reach Tably cloud" warning while it waits; paired, an Overview with "Paired with"
  and "Cloud connection" tiles, an "HQ data" tile (items, staff, tables, last update; not in the design, added with slice 3)
  and the POS / kitchen screen addresses.
- Sign-in (no design; Relay console PIN, plan §12): once paired, "Sign in to the console" with the managers' names
  (Avatar buttons) and the tablets' `PinPad` (4 to 6 digits, "Sign in"); the sidebar footer shows who is signed in and a Sign out button.
- Terminals page (Relay slice 4; the design shows only the sidebar item): "Add a tablet" (name, POS / Kitchen screen),
  then the QR code, the address and the 6-digit code with its countdown; below, the tablets and kitchen screens the
  Relay knows ("In HQ" from the HQ copy, "On this Relay" when paired here, last seen).
- Overview (Relay slice 5, `overview.tsx`, `GET /relay/overview`): the amber "No internet since …" banner as in the
  image, plus a red banner when the cloud is holding changes and an amber "This PC's clock is … ahead of / behind
  Tably's" banner past 2 minutes (both not in the design); tiles Cloud connection (last sync, or
  last contact · retrying every …), Queued changes (oldest · size), Connected tablets (seen in the last 2 min, plus
  kitchen screens) and Printers ("n need attention" with what is wrong, else "n ready"; the HQ data line moved under
  Cloud connection); the Sync queue (pending first, then the
  latest synced, at most 10; event · order number / drawer, source device, size, Pending sync / Synced) and On this
  network (tablets and kitchen screens with who is signed in, Online / Not seen; printers with their paper and Online /
  Check / Offline). Retry sync now runs a sync at once; Test print sends a test page to every printer.
- Printing page (no design; the design shows only the sidebar item): the printers with what they print, status and
  queue (waiting, not printed), Test print, Print again, edit and remove; an Add a printer form (name, address,
  port, 80 / 58 mm, receipts, kitchen stations).
- Differences: a change the cloud held
  still reads "Synced" in the queue (the Relay only learns how many were held, shown in the banner).
- Sync, Software and Logs pages (no design; the design shows only the sidebar items). Everything on them comes from this PC, so
  they work without internet. **Sync**: the overview's notices, tiles, what came down from HQ, the clock, and every change
  waiting or sent in the last 30 days (what it is about, never what is in it). **Software**: version, automatic updates and
  what an update waits for, Check for updates, certificate, database size. **Logs**: the last entries, warnings and errors,
  search, Copy for support; made only of known harmless fields and cleaned (`apps/relay/src/log-book.ts`).

**Relay offline** (terminal and kitchen display, Relay slice 4; no design)

- On a Relay, when the tablet cannot reach it: the status pill turns red "Relay offline" (`ConnectionStatus`
  `relay-offline`; amber "Offline · working locally" stays for a venue without internet). Signed in, the tablet keeps
  taking orders (slice 8, "Terminal offline queue" in `docs/relay-plan.md`): an amber bar under the top bar says
  "Working offline" with the number of changes waiting, a blue bar says "Sending n changes to the Relay…" after, and a
  red bar per refused change ("Not saved: Open table 2. That table already has an open order", Dismiss). Orders made
  offline show "not numbered yet" until the Relay numbers them. Pay, Split bill, Cash drawer and Closed bills are
  disabled while offline (a note says why); voiding a sent item says it needs the Relay. Signed out, a card covers the
  screen ("Relay offline", "closes by itself when the Relay is back"), because nobody can sign in without it.
  Decision 2 of `docs/relay-plan.md`: no cloud fallback yet. The pairing screens say to use the Relay console's QR
  code when the app is served by a Relay.

**Relay updates** (HQ `/devices/updates`; no design)

- Pause / Resume updates in the page header, a warning banner while paused (who and when), an info card when the cloud
  has no releases folder, a summary card (newest release, released to everyone or "Pilots only", how many pilots, and
  **Release x to everyone**), and a table per location: Pilot pill, Relay, version, update state pill with a line in
  words ("1.4.0 waits for the drawer to close", "1.3.0 failed its health check here and was undone") and **Make
  pilot** / **Remove from pilots**. Built from the HQ card, table and status pill patterns; linked from Devices
  ("Relay updates"). Members limited to one business or location see it read-only.

**Relay sync** (HQ `/devices/sync`, Relay slice 5; no design)

- Lists Relay changes the cloud could not apply (plan §8.6, `sync_quarantine`): what it was ("Payment",
  `payment.captured · seq 41`), when it happened at the venue, which Relay, and the reason (error code and message, or
  "Waiting for an earlier change" for events held behind the first one of their order or drawer). **Retry** replays
  that order's or drawer's held changes in order once the cause is fixed. "Recently settled" keeps who retried them, or kept Tably's version and why.
  Built from the HQ card, table and status pill patterns. Devices shows a warning banner with **Review** while any
  are waiting.
- Also (plan §8.4): "Flagged: removed staff and old PINs", the audit log entries for changes made or approved on a
  Relay by someone HQ had already removed or given a new PIN (who, "Approved it", why with when HQ did it, change,
  when, Relay and location).

## Inventory and purchasing (phase 4, `docs/design/04 inventory/`)

Boards (HTML in `source/`, PNG at 2x in `screens/`) drawn in slice 0 and **not built yet**; slice numbers are those of
`docs/phase-4-plan.md`. They live in HQ (the sidebar already lists Inventory and Purchasing); receiving and counting are
HQ pages meant for a tablet browser, gated by `inventory:receive` / `inventory:count`.

| Image                   | Screen                                                                                                                 | App / route                  | Status                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inventory-items`       | Stock items list: on hand, average cost, value, reorder level, category filters (food, beverage, packaging)            | HQ `/inventory`              | slice 1 built without the on hand, cost and value columns (they need the stock ledger, slice 2). The New stock item form follows the owner's picture of 2026-12-26 (one column; type, own category, storage area, maximum, opening stock against 3900) and keeps Tably's purchase unit and Made in the kitchen |
| `inventory-item-detail` | One item: movements, units and conversions, suppliers, recipes that use it                                             | HQ `/inventory/:id`          | slice 1-2 built: details, on hand, average cost, value, movements, purchase units and suppliers; slice 4: a Recipe button on prepared items (recipes that use an item are not listed yet)                                                                                                                      |
| `first-count`           | Go-live count with unit cost per item, posts opening stock (inventory up, opening balance equity up)                   | HQ `/inventory/counts/first` | built: Area column and area filter chips (an item's storage area is a free-text field on the item; items without one are under "No area"); the cost is typed per kg / L / each                                                                                                                                 |
| `suppliers`             | Supplier list and detail: terms, we owe, price history sparkline, items they sell                                      | HQ `/purchasing/suppliers`   | slice 1 built: list, detail, items they sell with editable prices; "We owe" added in slice 3; last order and the price sparkline come with the reports                                                                                                                                                         |
| `purchase-orders`       | PO list with status filters and totals                                                                                 | HQ `/purchasing`             | slice 3 built: stat tiles, status filters and search; "Arriving this week" counts sent orders expected from today to 7 days on; late ones are "overdue"                                                                                                                                                        |
| `purchase-order-detail` | PO-0042: lines, received per line, totals with "Sales tax and delivery", print / copy text                             | HQ `/purchasing/:id`         | slice 3 built: lines with received per line, totals, notes, deliveries with their bill, print / copy text / send / cancel / close; the edit form is a page of its own (`/purchasing/:id/edit`)                                                                                                                 |
| `receive-goods`         | Receiving on a tablet: steppers per line, price-variance warning                                                       | HQ `/purchasing/:id/receive` | slice 3 built in HQ (works in a tablet browser): steppers, price on the delivery note with the jump pill, short warning, tax and delivery, invoice number, "close the order" when short                                                                                                                        |
| `recipe`                | Recipe tab on a menu item: ingredients with waste %, cost, margin, modifier additions (incl. takeaway box), versioning | HQ `/recipes/:kind/:id`      | slice 4 built: stat tiles, ingredient table with waste % and live cost, prepared items, modifiers card, cost breakdown, history; a page of its own (no Details/Modifiers/Availability tabs: the menu edits those in its side panel); also used for modifier options and prepared items                         |
| `waste`                 | Log waste dialog (reason, quantity, cost)                                                                              | HQ `/inventory/waste`        | slice 6 built: Waste tab with the list (when, item, quantity, cost, reason pill, logged by, note under the item) and the Log waste dialog (item search, quantity in kg / L / each, cost at average, reason chips, note, the posting line); a page of its own instead of a dialog on `/inventory`               |
| `count-blind`           | Blind stock count on a tablet: areas, keypad                                                                           | HQ `/inventory/counts/:id`   | slice 7 built                                                                                                                                                                                                                                                                                                  |
| `count-review`          | Count review: variance, tolerance, manager approval, what posting does                                                 | HQ `/inventory/counts/:id`   | slice 7 built                                                                                                                                                                                                                                                                                                  |
| `inventory-reports`     | Theoretical vs actual usage, waste by reason (other tabs: stock value, usage, waste, price changes)                    | HQ `/reports/inventory`      | slice 8 built (tabs as links with `?tab=`, range chips, Export menu of the open tab; the reconciliation notice below; Low stock card on Stock value)                                                                                                                                                           |
| `needs-attention`       | Sold without a recipe, sales that could not deduct, negative stock                                                     | HQ `/inventory/attention`    | slice 5 built: three tiles, sold without a recipe (Add recipe / Recipe added), sales that could not deduct (Open item), negative stock with the last supplier (Receive or count opens the item); "re-run deductions" comes with slice 7                                                                        |

Deliberate differences and notes:

- Sample data is made up (Nonna's Kitchen demo); text says "Tax", never "VAT", and there is no input-tax line.
- Cleaning supplies are expenses, not stock: the supplier list shows City Cleaning Supply as "Expense only".
- Bills (Purchasing > Bills, no image): what is owed, Unpaid / Overdue / Paid / All, a Pay dialog (bank or the open drawer) and a bill for supplies (expense, default 6300); built in slice 3.
- `inventory:view` and `inventory:manage` are proposed in the plan and to be confirmed at slice 1; the boards only name
  `inventory:receive` and `inventory:count`.
- The recipe board shows "Cooking and prep overhead" as not tracked; costs include only stock items.

## Finance and reports (phase 5, `docs/design/05 finance/`)

Boards (HTML in `source/`, PNG at 2x in `screens/`) drawn in slice 0 of `docs/phase-5-plan.md`. `reports-hub` and
`sales-summary` replace the GBP/VAT images of `02 HQ (continue)`; the Figma chart of accounts, journal entry, profit and
loss and balance sheet stay the reference for those screens.

| Image             | Screen                                                                                                                             | App / route                                                        | Status                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reports-hub`     | Reports index: sections, favourites, scheduled reports (US version of `Reports – Hub`)                                             | HQ `/reports`                                                      | built (slice 1): sections from `REPORTS` in `@tably/domain`, unbuilt reports muted with "later", a Favourites row of chips on top; Schedule button and Scheduled panel since slice 8                                                                                                                                               |
| `sales-summary`   | Sales summary: tiles, per day vs previous period, by hour, by category, payments and tax (US version of `Reports – Sales summary`) | HQ `/reports/sales`                                                | built (slice 1): By item / By staff tabs shown as coming (slice 2); "Compare" is an on/off link, not a menu; Tips tile says "% of net" after refunds; the books line turns red when they differ; a "By channel" card (in venue / online orders, phase 7 slice 8) under Payments, not in the image                                  |
| `sales-by-item`   | Sales by item: sold, net, mix, recipe cost, margin, menu-engineering class                                                         | HQ `/reports/sales/items`                                          | built (slice 2): category select instead of the button; "Without a recipe" also counts items whose recipe has an ingredient with no cost; "No recipe" pill links to the recipe                                                                                                                                                     |
| `sales-by-staff`  | Sales by staff: orders, covers, net, tips, voids, refunds                                                                          | HQ `/reports/sales/staff`                                          | built (slice 2): four tiles above the table; refunds show count and amount                                                                                                                                                                                                                                                         |
| `kitchen-times`   | Kitchen times per station and hour; covers and table turns                                                                         | HQ `/reports/operations/kitchen` (covers at `/reports/operations`) | built (slice 3): the covers row of this board became its own tab (tiles, per day, covers by hour); the days line sits under the chips when the note is long                                                                                                                                                                        |
| `voids-refunds`   | Voids and refunds with reasons and approvers                                                                                       | HQ `/reports/operations/voids`                                     | built (slice 3): amounts of refunds include tips; dates in the browser's locale format                                                                                                                                                                                                                                             |
| `general-ledger`  | General ledger: one account, running balance                                                                                       | HQ `/finance/ledger`                                               | built (slice 4): tiles count lines, not payouts and refunds; at most 1 000 newest lines listed (the totals cover the range); Chart of accounts is a tab                                                                                                                                                                            |
| `trial-balance`   | Trial balance as of a date                                                                                                         | HQ `/finance/trial-balance`                                        | built (slice 4): as-of date field; each account's net balance in one column; account names open the ledger                                                                                                                                                                                                                         |
| `manual-entry`    | Manual journal entry waiting for a second approver (over $500)                                                                     | HQ `/finance/manual/:id`                                           | Built (phase 5 slice 5): status, typed by, a banner only for entries still waiting from the old $500 rule (new ones post at once since 2026-12-26), lines (location per entry), description, rules (period open or locked), Reject with a reason / Approve and post, Withdraw, Edit draft; title carries the JE number once posted |
| `bank-payouts`    | Bank and payouts, Record card payout dialog                                                                                        | HQ `/finance/bank`                                                 | Built (phase 5 slice 7): the dialogs also ask the location and the day the money arrived; a Cash deposits table, Reference and Undo columns added; "Match statement" (`/finance/bank/match`) is a tab with no board                                                                                                                |
| `sales-tax`       | Sales tax per rate and location, payments                                                                                          | HQ `/finance/sales-tax`                                            | Built (phase 5 slice 7): opens on last month; an "Agrees with the books" line, Confirmation and Undo columns added                                                                                                                                                                                                                 |
| `tips-payout`     | Tips held and owed, Pay out tips dialog                                                                                            | HQ `/finance/tips`                                                 | Built (phase 5 slice 7): "Paid from" (drawer or bank transfer) added to the dialog, a list of payouts with Undo under the table                                                                                                                                                                                                    |
| `month-end`       | Month end: checklist, Posted after close, lock, QuickBooks Online and CSV export                                                   | HQ `/finance/close`                                                | Built (phase 5 slice 8): month select; stock lines only when stock is kept; a line for manual entries not posted; who locked and unlocked, and what QuickBooks needs, in the side card; a long month has several QuickBooks files                                                                                                  |
| `schedule-report` | Schedule a report dialog                                                                                                           | HQ `/reports`                                                      | Built (phase 5 slice 8): Location is its own select; people are a list of checkboxes, not chips; weekly asks the day; open a schedule in the panel to change or stop it                                                                                                                                                            |

## Staff and payroll (phase 6, `docs/design/06 staff/`)

Boards (HTML in `source/`, PNG at 2x in `screens/`) drawn in slice 0 of `docs/phase-6-plan.md`. No HR image existed before.

| Image             | Screen                                                                                             | App / route                                   | Status                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staff-list`      | Staff with job roles, pay, type and sign-in                                                        | HQ `/staff`                                   | built (slice 1): pay column for payroll only                                                                                                                                                                                                                              |
| `staff-profile`   | Job roles and pay rates, rate history, employment, payroll id                                      | HQ `/staff/:membershipId/pay`                 | built (slice 1)                                                                                                                                                                                                                                                           |
| `labour-settings` | A location's labour rules and minimum wage; warning for a state whose overtime rules are not built | HQ `/locations/:locationId/labour`            | Built (phase 6 slice 1): reached from the locations list (no location tabs yet); minimum wage added inline                                                                                                                                                                |
| `terminal-clock`  | Clock in as a job role, my week                                                                    | Terminal (after PIN sign-in)                  | built (slices 2-3, 5): "My week" (published shifts) and today on the rota; today's entries listed under it; works offline on a Relay                                                                                                                                      |
| `timesheets`      | Timesheets of a pay period, edits to approve                                                       | HQ `/timesheets`, `/timesheets/:membershipId` | built (slice 4). Tips column (payroll only) since slice 7; the location is the sidebar's picker; Approve also offers Lock for payroll                                                                                                                                     |
| `rota-week`       | The week's rota with labour cost and % of forecast                                                 | HQ `/rota`                                    | built (slice 5). Select a day / a shift to add or change it (no drag yet); the location is the sidebar's picker; leave on the person's days (slice 6); the target is the location's (labour rules, 30% until set)                                                         |
| `leave`           | Leave requests, balances, Request leave dialog                                                     | HQ `/leave`                                   | built (slice 6). Approved leave listed too (cancel); payroll also gets the policies and Adjust a balance; the location is the sidebar's picker; sick balances read "from Gusto" as the provider reported them                                                             |
| `pay-run`         | Pay run with Gusto's results and the posting                                                       | HQ `/payroll/:id`                             | built (slice 7). Download Gusto file is off, shown as "Gusto file · needs template" (plain CSV instead); Mark as sent, Import results with a column-mapping step; Leave column added; `/payroll` lists the periods; Reverse pay run and reversed runs (not in the design) |
| `labour-report`   | Labour cost against sales by job role                                                              | HQ `/reports/labour`                          | built (slice 8). Shared range chips (no This / Last week); cost from all clocked time; tables by location and day added; managers see standard rates and no salaried line                                                                                                 |

## Customers and discounts (`docs/design/09 customers and discounts/`)

**Approved 2026-12-24, with HQ's own sidebar. All eight boards are built (2026-12-25).**

| Image                        | App      | Route / screen                |
| ---------------------------- | -------- | ----------------------------- |
| `terminal-discount`          | terminal | Order screen > Discount       |
| `terminal-discount-approval` | terminal | `ApprovalDialog`              |
| `terminal-discount-applied`  | terminal | Order screen                  |
| `terminal-guest-credit`      | terminal | Payment screen > Guest credit |
| `customers`                  | hq       | `/customers`                  |
| `customer-profile`           | hq       | `/customers/:id`              |
| `guest-credit`               | hq       | `/guest-credit`               |
| `guest-credit-payment`       | hq       | `/customers/:id?pay=1`        |

Deliberate differences: the sidebar module is **Customers**, not CRM; an account on hold can be chosen on the terminal, because a
manager's PIN lets it through; a profile adds Write off (owners), Delete customer and, on the terminal, a Customer row on the order. Two later
terminal steps have no mockup and follow the ones beside them: **New customer** (name, phone, their consent) behind "Whose bill is
it?", and **Guest pays what they owe** on the cash drawer; the refund screen says how much goes back in money and how much off an
account. In HQ, without a mockup either: **Merge a copy** (`/customers/:id/merge`: choose, then before and after side by side) and **Pay back credit**
(owners), a dialog like Record payment. What
they assume, and the questions they leave, are in that folder's README; the discount rules are in `docs/promotions-plan.md`.

Built without a mockup, in the look of the pages beside them (2026-12-25): **Segments** (`/customers/segments`, `/customers/segments/:id`: tiles, chips
and table like Customers), **Roles** (`/staff/roles`; the planned matrix `hq-settings-roles-permissions` became a list with a dialog of ticks, under Staff)
and **Ask for leave** on the terminal (from the clock screen, two cards like it).

## Loyalty (`docs/design/10 loyalty/`)

**Waiting for approval, nothing is built.** Eight boards for `docs/loyalty-plan.md`: `loyalty`, `loyalty-settings`, `customer-points` (HQ);
`terminal-loyalty-find`, `terminal-loyalty-reward`, `terminal-loyalty-split`, `terminal-loyalty-refund`, `receipt-loyalty` (terminal).

## Phase 8 (`docs/design/11 phase 8/`)

Slice 1 of `docs/phase-8-plan.md`, approved and built 2026-12-27. Where a picture and the plan differ, the plan was followed:

| Image              | App | Route / screen                                                                                           |
| ------------------ | --- | -------------------------------------------------------------------------------------------------------- |
| `bill-new`         | hq  | `/purchasing/bills/new`                                                                                  |
| `bill-detail`      | hq  | `/purchasing/bills/:id`; goods and older bills too                                                       |
| `supplier-account` | hq  | `/purchasing/suppliers`; no "See the $250.00" button: the account's name opens its ledger                |
| `customer-account` | hq  | `/customers/:id`: the page keeps its layout and names the account; so does `/guest-credit` (not drawn)   |
| `report-print`     | hq  | every page with Export: a Print button; a report over 10,000 rows is refused in the tab that Print opens |
| `report-print-pdf` | hq  | the PDF that Print opens (the export's layout)                                                           |

Slice 2, approved and built 2026-12-28. The history is plain text (no bold), and archived categories without items or value wait
behind "Show archived":

| Image                    | App | Route / screen                                |
| ------------------------ | --- | --------------------------------------------- |
| `stock-categories`       | hq  | `/inventory/categories`                       |
| `stock-category-dialogs` | hq  | its Rename and Archive dialogs                |
| `stock-items-category`   | hq  | `/inventory`: the category filter             |
| `stock-value-category`   | hq  | `/reports/inventory`: Stock value by category |

Slice 3, built 2026-12-28 (the owner's yes was given for all of slices 2 to 7). An item's page keeps its cards under "Where it is"; a
station without a place says "The usual place"; the receiving, waste, transfer and credit note forms ask for the place only at a
venue with more than one (not drawn):

| Image            | App | Route / screen                                        |
| ---------------- | --- | ----------------------------------------------------- |
| `storage-places` | hq  | `/inventory/places`                                   |
| `place-move`     | hq  | its Move stock dialog, also on an item's page         |
| `item-places`    | hq  | `/inventory/:id`: where it is, and movements by place |
| `count-place`    | hq  | `/inventory/counts`: Start count asks for the place   |

Slice 4, built 2026-12-28. The bars show one decimal; "Value by category" leads to the stock value report:

| Image                 | App | Route / screen         |
| --------------------- | --- | ---------------------- |
| `inventory-dashboard` | hq  | `/inventory/dashboard` |

Slice 5, built 2026-12-28. The review is the count page's; its "Post anyway" shows only while sales may be missing:

| Image            | App | Route / screen                              |
| ---------------- | --- | ------------------------------------------- |
| `daily-closing`  | hq  | `/inventory/closing`                        |
| `closing-review` | hq  | `/inventory/counts/:id`, a closing's review |

Slice 6, built 2026-12-28. The link to Daily closing is under the venues, once; a venue that is not set up for Simple is named in the dialog
(not drawn). Not drawn: a note on Profit & loss (Audit) and on the inventory report's Usage and Theoretical tabs (Simple, Audit):

| Image              | App | Route / screen                         |
| ------------------ | --- | -------------------------------------- |
| `inventory-method` | hq  | `/settings/inventory-method`           |
| `method-change`    | hq  | its Change the inventory method dialog |

Slice 7, built 2026-12-28. On a phone a bar at the bottom leads to "Your order"; HQ names an old Relay and a missing check against robots
(not drawn):

| Image                   | App        | Route / screen                                                             |
| ----------------------- | ---------- | -------------------------------------------------------------------------- |
| `table-order`           | storefront | `/:slug/t/:code`                                                           |
| `terminal-table-orders` | terminal   | Table orders (floor), and the alert on every screen                        |
| `storefront-switches`   | hq         | `/locations/:id/storefront`: What guests can order                         |
| `table-codes`           | hq         | `/qr-codes` while Table orders is on; as before (menu only) when it is off |
| `report-table-orders`   | hq         | `/reports/operations/table-orders`                                         |

Built without a mockup: on the kitchen display, a bar under the top bar, only on a screen set to one kitchen, saying how many tickets
without a station wait (Show opens them).

## Subscriptions and the storefront (phase 7, `docs/design/07 storefront/`)

Boards (HTML in `source/`, PNG at 2x in `screens/`) drawn in slice 0 of `docs/phase-7-plan.md`. Plan prices on them are
examples; the real ones are settings Tably fills in before billing goes live.

| Image                 | Screen                                                                     | App / route                       | Status                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plan-billing`        | Plan, trial, locations used, next charge, invoices, what the plan includes | HQ `/settings/plan`               | built (slices 1-2; "Price not set" until Tably sets prices)                                                                                            |
| `change-plan`         | Change plan dialog, continue to the processor's page                       | HQ `/settings/plan`               | built (slice 2; prices show "Price not set")                                                                                                           |
| `billing-read-only`   | HQ read-only after the grace period; Pay the bill and Export data stay     | HQ (every page's banner)          | built (slice 2, `BillingBanner`; Export data opens `/finance/close`)                                                                                   |
| `storefront-settings` | A location's storefront settings and opening hours                         | HQ `/locations/:id/storefront`    | built (slice 3; several periods a day, no location tabs, see plan)                                                                                     |
| `payments-account`    | The business's processor account and how the money moves                   | HQ `/settings/payments`           | planned, slice 5                                                                                                                                       |
| `store-menu`          | The guest's location page with basket                                      | Storefront `/:slug`               | built (slices 3-4, 6)                                                                                                                                  |
| `store-checkout`      | Checkout with the processor's card fields                                  | Storefront `/:slug` (Your order)  | built (slice 6, pay at pickup: no card fields, inside the order card; slice 9: optional e-mail with consent wording, Turnstile widget, privacy notice) |
| `store-status`        | The guest's order status (phone)                                           | Storefront `/:slug/orders/:token` | built (slice 6; waiting / accepted / paid / rejected / expired)                                                                                        |
| `online-orders`       | Online orders today                                                        | HQ `/online-orders`               | built (slice 6; pay-at-pickup tiles, Accept / Reject, pause)                                                                                           |
| `kds-online`          | Online tickets on the kitchen display, pause switch                        | KDS                               | built: tickets say `#12 · Lucia`, "Online · pickup 18:45"; the pause switch is on the terminal                                                         |

## Phase 9 (`docs/design/12 phase 9/`)

Slice 1 of `docs/phase-9-plan.md`, built 2026-12-28. The days are the range chips the other reports have; the sidebar has both under Reports >
Finance. Not drawn: the note naming venues whose Relay is behind, and a Statement button on `/customers/:id`:

| Image                | App | Route / screen                                       |
| -------------------- | --- | ---------------------------------------------------- |
| `customer-ledger`    | hq  | `/reports/customer-ledger`                           |
| `customer-statement` | hq  | `/customers/:id/statement`; Print opens it as a PDF  |
| `supplier-aging`     | hq  | `/reports/supplier-aging`, tab By age                |
| `supplier-payments`  | hq  | `/reports/supplier-aging?tab=payments`, tab Payments |

Slice 2, built 2026-12-28. Two differences on purpose: the days are the range chips the other finance pages have, and the cash accounts are chips to
click on and off instead of a list. Not drawn: the reasons a transfer cannot be sent (locked month, accounts that cancel out, less held today):

| Image               | App | Route / screen                                                         |
| ------------------- | --- | ---------------------------------------------------------------------- |
| `cash-flow`         | hq  | `/finance/cash-flow`                                                   |
| `cash-flow-line`    | hq  | `/finance/cash-flow/line?line=`                                        |
| `balance-transfer`  | hq  | `/finance/transfer`; a button on `/finance/journal`                    |
| `account-cash-flow` | hq  | `/finance/accounts?account=`: "In the cash flow", and who changed what |

Slice 3, built 2026-12-28. On purpose different: the days of the register are the range chips the other finance pages have, and the till's dialog says
that a ticket which never came out is marked PRINTED LATE. Not drawn: the note naming venues whose Relay is behind or too old, and Turn down's reason:

| Image                                                 | App      | Route / screen                                                          |
| ----------------------------------------------------- | -------- | ----------------------------------------------------------------------- |
| `write-off-register`                                  | hq       | `/reports/write-offs`                                                   |
| `write-off-ask`, `write-off-waiting`, `write-off-own` | hq       | `/customers/:id`: the Write off dialog, a waiting request, a lone owner |
| `write-off-decide`                                    | hq       | `/reports/write-offs` and `/customers/:id`: the dialog that agrees      |
| `kitchen-reprints`                                    | hq       | `/reports/operations/reprints`                                          |
| `terminal-print-again`                                | terminal | Order view, a sent item: Print again (Relay venues only)                |
| `kitchen-reprint-paper`                               | relay    | Kitchen ticket printed again or late                                    |

Slice 4, drawn 2026-12-28 (§7 of the plan). 4a = invoices, **built 2026-12-28**; 4b = quotations, **built 2026-12-29**. Deliberate differences in 4a: the list has the
Customers tabs above it and the range chips of the finance pages instead of a select; the credit note dialog starts from "Owed on this invoice", because the account may
hold other debts; the first number is a field, fixed once an invoice is issued; the sales summary keeps its layout and gets an Invoices tile (only when there are any) and
a row in the channel card. Not drawn: the billing address, tax number and "pays no sales tax" on the customer form, exempt sales on the sales tax report, throwing a draft
away, withdrawing an invoice for bills. Differences in 4b: the Customers tabs and a Drafts filter on the list; "No, thank you" asks why before it is sent; the link to copy, a change that
waits, older versions, "They answered…" (by phone) and Withdraw on the quotation's page are not drawn; the customer's page shows the seller's name without a logo.

| Image              | Part | App        | Route / screen                                               |
| ------------------ | ---- | ---------- | ------------------------------------------------------------ |
| `invoices`         | 4a   | hq         | `/invoices`: drafts, to be paid, late, paid                  |
| `invoice-new`      | 4a   | hq         | `/invoices/new`: work outside the till, typed in lines       |
| `invoice-bills`    | 4a   | hq         | `/invoices/new`: bills already on the account; posts nothing |
| `invoice-issue`    | 4a   | hq         | The dialog before issuing: number, days, what posts          |
| `invoice`          | 4a   | hq         | `/invoices/:id`: issued, its credit note and e-mails         |
| `invoice-credit`   | 4a   | hq         | `/invoices/:id`: the credit note dialog                      |
| `invoice-paper`    | 4a   | hq         | The PDF a customer gets                                      |
| `invoice-settings` | 4a   | hq         | `/settings/invoices`: how to pay, numbers, changes           |
| `sales-invoices`   | 4a   | hq         | `/reports/sales`: the Invoices channel                       |
| `quotations`       | 4b   | hq         | `/quotations`                                                |
| `quotation-new`    | 4b   | hq         | `/quotations/new`, `/quotations/:id/edit`                    |
| `quotation-send`   | 4b   | hq         | `/quotations/:id`: the dialog before sending                 |
| `quotation-guest`  | 4b   | storefront | Storefront `/q/<token>`: the customer answers                |
| `quotation-yes`    | 4b   | hq         | `/quotations/:id` after a yes                                |

Slice 5, drawn and **built 2026-12-29** (§8 of the plan). Differences: the rounding is saved at once when it is chosen; an old rate and venues with an older Relay each have a line of their own, not drawn.
Since 2027-01-02 it is a part of Settings › Taxes & currency, not a page of its own (`docs/repair-settings-kitchen-plan.md`); `built/settings*` are pictures of that page.

| Image                     | App             | Route / screen                                        |
| ------------------------- | --------------- | ----------------------------------------------------- |
| `second-currency`         | hq              | `/settings`, Currency: the card "Second currency"     |
| `second-currency-jump`    | hq              | The same: a rate far from the last one is asked about |
| `receipt-second-currency` | terminal, relay | The printed bill and the till's receipt screen        |

Slice 6, drawn and **built 2026-12-29** (§9 of the plan). Differences: the person's name stands above the page, as on a customer's; their bills and repayments are the tables of a customer's
page; a repayment names its amount first, like a customer's payment; the days of the reports are the range chips. Not drawn: one's own account (nothing can be done on it), staff credit
turned off, an account 1060 the business uses for something else, agreeing to a transfer, and the requests turned down.

| Image                   | App      | Route / screen                                                                    |
| ----------------------- | -------- | --------------------------------------------------------------------------------- |
| `staff-credit`          | hq       | `/staff/credit`                                                                   |
| `staff-account`         | hq       | `/staff/credit/:id`                                                               |
| `staff-credit-wages`    | hq       | The same: "Record a repayment", from wages                                        |
| `credit-transfer-ask`   | hq       | `/customers/:id` and `/staff/credit/:id`: "Move debt…"                            |
| `credit-transfers`      | hq       | `/reports/credit-transfers`                                                       |
| `staff-credit-report`   | hq       | `/reports/staff-credit`                                                           |
| `terminal-staff-credit` | terminal | Paying on an account: the person marked "Staff", then the manager approval dialog |

Slice 7, drawn and **built 2026-12-29** (§10 of the plan). Differences: no tabs of the other finance pages; "As of" is a date with Show; the button is "Add the asset"; what the books already have stands in
a card of its own, "Is it this one?", at the end of the form. Not drawn: undoing an asset or a sale, a business whose own 1500, 1590 or 6700 is something else, and what is on 1500 but not in the register.

| Image                 | App | Route / screen                                                         |
| --------------------- | --- | ---------------------------------------------------------------------- |
| `fixed-assets`        | hq  | `/finance/assets`                                                      |
| `fixed-asset-add`     | hq  | `/finance/assets/new`                                                  |
| `fixed-asset`         | hq  | `/finance/assets/:id`                                                  |
| `fixed-asset-sell`    | hq  | The same: "Sold or scrapped…"                                          |
| `supplier-bill-asset` | hq  | `/purchasing/bills/:id` and `/purchasing/bills/new`: an equipment line |

## Phase 10 (`docs/design/13 phase 10/`)

Three additions to the staff terminal, built 2026-12-29 in the design it has. These are pictures of the built screens, taken by the browser tests
(`SIDEBAR_SHOTS=<folder>`), not mockups:

| Image                            | App      | Route / screen                                                              |
| -------------------------------- | -------- | --------------------------------------------------------------------------- |
| `order-search`, `offline-search` | terminal | Order view: items found by name in all categories, 12 on the pad; offline   |
| `options-quantity`               | terminal | Order view (dialog): the options open with the quantity typed on the pad    |
| `order-print-bill`, `order-768`  | terminal | Order view: Print bill; the same on a tablet held upright                   |
| `bill`, `bill-printed`           | terminal | The receipt screen as "Bill": NOT PAID and what is due; the browser's print |
| `relay-bill`                     | terminal | The same at a Relay venue                                                   |
| `receipt-paid`                   | terminal | The receipt of that bill once paid, as it always was                        |
| `floor-totals`                   | terminal | Floor plan: total, guests and minutes on busy tables, small round ones too  |

Part 2, tables and waiters, has mockups in `screens/` (source in `source/`, generator in `tools/`) and pictures of what was built beside them:

| Mockup             | Built                | App      | Route / screen                                                     |
| ------------------ | -------------------- | -------- | ------------------------------------------------------------------ |
| `move-menu`        | `till-move-menu`     | terminal | Order view > Move or hand over                                     |
| `move-table`       | `till-move-table`    | terminal | The same: Move to another table                                    |
| `join-bills`       | `till-join`          | terminal | The same: Join with another bill                                   |
| `move-items`       | `till-move-items`    | terminal | The same: Move some items                                          |
| `hand-over`        | `till-hand-over`     | terminal | The same: Hand over                                                |
| `protected-bill`   | `till-protected`     | terminal | Order view: another waiter's bill where the location protects them |
| `protected-pin`    | `till-protected-pin` | terminal | The same: a manager's PIN opens it for 15 minutes                  |
| `receipt-copy`     | `receipt-copied`     | terminal | Receipt: the second print of a paid bill                           |
| –                  | `kds-moved`          | kds      | Board: the new table and waiter on tickets that were already there |
| `hq-protect-bills` | `hq-protect`         | hq       | `/locations/:locationId/bills`                                     |
| `hq-order-history` | `hq-order-moves`     | hq       | The order panel (`?order=<id>`): Timeline and Audit                |

Different from the mockups: a bill that is part paid says so once it is chosen, not in the list; the HQ history is in the order panel, not a page.

Part 3, cash control, has no mockups: it is built from the components of the drawer screen, the payments report and Live shifts. Pictures of what was built, taken by `e2e/cash-control.spec.ts` and `e2e/relay-offline.spec.ts`:

| Image                                         | App      | Route / screen                                                      |
| --------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `till-cashier-hidden`, `till-cashier-shown`   | terminal | Floor > Cashier: before and after "Show totals"                     |
| `till-old-drawer`                             | terminal | Floor plan with a drawer of an earlier day open: no new orders      |
| `till-check-payments`, `till-payment-problem` | terminal | Floor > Check payments: confirm, or report a problem                |
| `hq-check-setting`                            | hq       | `/locations/:locationId/bills`: the second setting                  |
| `hq-close-drawer`, `hq-shift-closed`          | hq       | `/shifts`: "Close drawer…", and the shift among the past ones       |
| `hq-relay-shift-closed`                       | hq       | The same where the Relay closed it                                  |
| `hq-payments-check`                           | hq       | `/reports/payments`: to check, checked or problem, with who said so |

Part 4, kitchen and waiter, has no mockups either: it keeps the design of the kitchen display, the order screen and the floor plan. Pictures of what was built, taken by `e2e/kitchen-waiter.spec.ts` and `e2e/relay-offline.spec.ts`:

| Image                                | App      | Route / screen                                                                      |
| ------------------------------------ | -------- | ----------------------------------------------------------------------------------- |
| `kds-start`                          | kds      | Start page: a card per station, one for tickets without one, and all of them        |
| `kds-items`                          | kds      | Board: items sent, preparing and ready, the way back, "Can't make this"             |
| `kds-cant-make`                      | kds      | The same (dialog): the reason, and sold out in one step                             |
| `till-ready`, `till-ready-floor`     | terminal | The bar "Ready to serve" on the order view and the floor, where the table is marked |
| `till-ready-amber`, `till-ready-red` | terminal | The same after 5 and after 10 minutes, with Silence                                 |
| `till-kitchen-list`                  | terminal | "See all": everything the kitchen has for this waiter                               |
| `till-cant-make`, `till-taken-off`   | terminal | Order view: the kitchen's question under the item, and the item off the bill        |
| `till-failed-prints`                 | terminal | Floor > Failed prints, at a Relay location                                          |
| `hq-voids-kitchen`                   | hq       | `/reports/operations/voids`: asked by the kitchen                                   |

## Bills on hold at the till (`docs/relay-plan.md` §8.9)

No picture was drawn for these; they use the till's own notices, lists and buttons.

| App      | Route / screen                                                                                                                | Status |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------ |
| terminal | Floor: a notice while a PC that was paired again compares its bills, and when some need a manager; "Bills on hold" lists them | built  |
| terminal | Order view: a bill on hold is shown, says why, and has no button to change, pay, refund or print it                           | built  |
| hq       | `/devices/sync`: both records of the bill; "Retry", or "Keep Tably's version" with a reason                                   | built  |

## HQ kitchen (`docs/design/kitchen/`)

HTML source in `source/`. All three are in the sidebar module Kitchen, after Menus, and show one location: the selected one.

**Since 2027-01-02 these pages are the kitchen screen's board** (`15 kitchen and terminal`, built once in `packages/ui/src/kitchen/` for both apps), in
HQ's frame. That replaces the older look of the first two images; `built/` has pictures of what is there now, taken by `e2e/kitchen-pages.spec.ts`.

| Image              | App | Route / screen                                                                                                | Status                                             |
| ------------------ | --- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `kitchen-display`  | hq  | `/kitchen/display`: the kitchen screen's board (`built/beside-display`, `built/full-screen`, `built/sending`) | replaced by the kitchen screen's design            |
| `kitchen-orders`   | hq  | `/kitchen/orders`: the same tickets and steps as a compact list (`built/orders`)                              | replaced by the kitchen screen's design            |
| `kitchen-stations` | hq  | `/kitchen`: the start page's station cards, four figures, what needs attention, sold out (`built/stations`)   | figures and lists as drawn, station cards replaced |

- **The same on both**: lanes, cards, words, buttons, timers and their colours, the order of the tickets, tickets of earlier days at the end of each lane
  ("From earlier days", with the day instead of a timer), station names and numbers, the line at the foot, every dialog.
- **Only in HQ**: the order behind a ticket's name (a link, not in full screen); on the stations page the oldest ticket and average of each station, the four
  figures, "Needs attention" with "Mark served" for food that waits 5 minutes or longer, and "Back on".
- **Differs because it has to**: HQ follows its light or dark look, the kitchen screen is always dark. Beside HQ's sidebar three lanes fit from 930px of room
  (the compact list: 680px), below that it is one lane with tabs, as on the kitchen screen below 1024px. HQ's page scrolls as a page with the foot kept in
  view; in full screen each lane scrolls, as on the kitchen screen. "86 an item", "Mark as sold out" and "Back on" are for people who may change the menu.
- **At a location with a Relay** a tap shows "Sending to the kitchen…" until the Relay made the change: a few seconds, up to 15 for the first one. The Relay
  must be 0.1.11 or newer. With an older one, one that is out of reach, or in an organisation that only reads, there are no buttons for the tickets, and a line
  says why; while the Relay is away also how old the picture is. When HQ itself cannot be reached the buttons wait.
- With "All locations" selected the page names the location it shows.

## HQ top bar, template customizer and notifications (`docs/design/14 update design/`)

The Figma pictures and their measurements are in `docs/update-design.md`; `built-*.png` (light, and `-dark`) are pictures of what was built, taken by
`e2e/top-bar.spec.ts`, `e2e/notifications.spec.ts` and `e2e/customizer.spec.ts` with `SIDEBAR_SHOTS=<folder>`.

| Image                                                   | App | Route / screen                                                    | Status |
| ------------------------------------------------------- | --- | ----------------------------------------------------------------- | ------ |
| `top-bar-dashboard-tools`                               | hq  | The top bar of every page (`components/top-bar.tsx`)              | built  |
| `built-top-bar-1440` … `-390`                           | hq  | The same at 1440, 1280, 1024, 768 and 390px, with a Relay offline | built  |
| `built-rail`                                            | hq  | The collapsed sidebar, 72px, with a module's pages open           | built  |
| `built-search`, `built-search-customer`                 | hq  | The search dialog (Ctrl K / ⌘K)                                   | built  |
| `built-calendar`, `built-account`                       | hq  | The trading day's calendar; the account menu                      | built  |
| `dashboard-customizer-open`                             | hq  | Template customizer (`built-customizer`, `-custom`, `-phone`)     | built  |
| `notifications-popover`, `dashboard-notifications-open` | hq  | The bell's popover (`built-notifications-popover`)                | built  |
| `notifications-page`                                    | hq  | `/notifications` (`built-notifications-page`, `-phone`, `-empty`) | built  |
| `dashboard-messages-open`, `messages-page`              | –   | Messages                                                          | later  |

- **Later, and no button for it until then**: language (EN), direction (LTR / RTL), messages, reservations.
- Matches: sizes, order and gaps of the bar (36px buttons, 288px search, 24px sides), the 72px bar of icons with 40x36 buttons.
- Differs on purpose: the date is written the American way ("Thu, Dec 17") and is the location's trading day; "Ctrl K" where the person is not on a
  Mac; the sidebar keeps today's menu, and its icons open a panel with the module's pages (the prototype's do nothing). The narrow
  bar has no switch between organisations: expand the sidebar for it.
- Without a picture, built from the design system: the search dialog, the calendar, the account menu, the module panels, and the bar below 1440px. It goes
  by its own width, not the window's, so a collapsed sidebar leaves room for more: the search becomes an icon first, then the sync pill, then the date goes.

**Template customizer**

- Matches: the drawer (384px; heading, sections, 40px tracks, 28px colours, the pencil, 40px font list, "Reset to Default"), the custom sidebar's row and
  its colours. `built-look-*` are eight looks on the dashboard, `built-red-theme-delete` a button that deletes in the red theme.
- Differs on purpose: no "Direction" (later); Red is `#B91C1C`, not `#DC2626`, which is danger's; the dark theme has a line that says what a Light and a
  Dark top bar are there; "Layout" is left out where the page is no wider than the box, "Sidebar style" below 1024px; the colours of a sidebar are swatches.
- Small grey text is a little darker in HQ's light theme (`#5A687D`, was `#64748B`): on a grey track it had 4.3:1. Danger and info on their own soft
  grounds (3.9:1 and 4.2:1, light theme) are the design's and the same in every look: change them in the design system, for every app, or not at all.
- Without a picture: every colour's dark version, the three colours behind the pencil, the phone.

**Notifications**

- Matches: the popover (384px, title and "N new", four rows with a round icon, "View all notifications"), the page (title with "N unread", "Mark all as
  read", All / Unread, the type filter, Today and Earlier, 44px icon tiles, a dot on a new one, the type at the end of the row, "Showing all N notifications").
- Differs on purpose: no reservations, reports or stock transfers (not among what Tably tells of); refunds only, not every payment; the types are Orders,
  Inventory, Devices, Approvals and Payments; the page is called "Notifications" in the top bar, as in the sidebar, not "Activity"; in the popover read
  rows are grey and new ones have the page's dot, as the latest four may be read already.
- Without a picture: loading (grey rows), "Nothing has happened yet", "Your notifications did not load" with Try again, "You have read everything", the
  phone, older ones in pages of 25 (Older, Newest). The bell is left out for somebody whose role hears of nothing.

## Kitchen screen and terminal (`docs/design/15 kitchen and terminal/`)

From the Figma page "kitchen and tables"; `figma-layers.xml` has every layer's place and size. `built/` are pictures of what was built, at 1440px
unless the name says another width; `built/beside-*` has the design on the left and the built screen on the right. Names, prices and times in the pictures are examples, and "Concept layout" and "Illustrative seating and statuses" are the
designer's notes: neither is on a screen. The plan and its choices: `docs/kitchen-terminal-plan.md`.

| Image                                                                                                       | App      | Route / screen                                                                | Status |
| ----------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------- | ------ |
| `kitchen-display`                                                                                           | kds      | The board: Start cooking, Cooking, Finish (`built/kitchen-display`, `-start`) | built  |
| `floor-bar`, `floor-dining-room`, `floor-e2e-room`, `floor-offline-room`, `floor-qa-patio`, `floor-terrace` | terminal | Floor plan, one picture per room background (`built/floor-*`)                 | built  |
| `order-open-takeaway`                                                                                       | terminal | An open order (`built/order-open-takeaway`)                                   | built  |
| `order-taking-new`                                                                                          | terminal | Order taking: a new order (`built/order-taking-new`, `-delivery`)             | built  |

**Kitchen screen**

- Matches: the 80px bars, stations with their numbers, title, the three lanes and their headings, cards with one 56px button in the lane's colour, the red and amber
  heading with its words, the line at the bottom with "n over target" only when there are any.
- Differs on purpose: item rows are 48px apart (40 drawn) so that a finger hits them, and options and notes are 14px (12 drawn), as before. An item that was started has
  its undo beside the X; in Finish only the undo, as "Can't make this" means nothing for food that is made. "Sent", "Ready" and "Served" stand beside an item
  that is not as far as its card. After the first ticket of the day the line says how many were finished and the average.
- Without a picture: the start page, tickets without a station, a question to the waiter ("Waiting for the waiter", the button is off), voided items, online orders,
  no connection, and the narrow screens: one lane with three tabs below 1024px, the stations in a second row; below 820px height the title gets smaller.
- Since 2027-01-02: **tickets of earlier days** stand at the end of their lane under "From earlier days", with the day instead of a timer, and are in none of the numbers.
  The board is shared with HQ (`packages/ui/src/kitchen/`, "HQ kitchen" above).

**Terminal top bar and floor plan**

- Matches: the 80px bar (brand, business, location, "Terminal", the two tabs, connection, the person), title and line, the row of equal area buttons, the room card (name,
  available tables, "ROOM 01 / 06", description, the plan, tables and seats, location name, legend), table shapes and chairs by seats, the six rooms, My tables with its groups
  and buttons, the colours of each state.
- Shapes go by seats only: up to 2 small, up to 5 for four, up to 9 round ends, 10 and more long. The pictures draw two-seaters rounder in the bar and umbrellas round;
  one rule for every room was chosen.
- Differs on purpose: a busy table shows its total and minutes where the picture has seats. The number on a table with ready food (amber after 5 minutes, red after 10) and the "!" of
  a kitchen question stay. The minutes go under the total where a bill over $1,000 stands on a small table.
  The legend's dots have the same fill as the tables. "Choose a free table" is pale until a table is chosen, as it does nothing before.
  "Banquettes" and "Main dining" stand 8px higher, clear of the first row of tables. "Cashier" is there for whoever may open it.
- Real tables stand where HQ put them, so they are not in the middle of the drawn furniture until somebody moves them in HQ > Tables, on the same background. Where two lie too
  close at this size, the tablet moves the second one to the nearest free place, on the screen only; a full room scrolls.
- Without a picture: 1024px (My tables 320px wide, names of areas in full, the row scrolls), below 1024px (one column, the buttons stand at the bottom of the screen), heights below
  860px (smaller headings), no connection, the old drawer, Table orders, Online orders, Check payments and Failed prints (below the other buttons, when they apply).
- The other screens that had the old bar have the new one with their own title in its middle; sign-in too.
- HQ > Tables (no picture): the plan is the tablet's, smaller: same room, same shapes. "Background" opens the seven rooms as small pictures and the description.
  `08 sidebar/tables.png` is how it looked before.

**An open order** (the order on the left, the menu on the right)

- Matches: back button, title, number and waiter, state, Customer, lines with their state and time, unsent lines on the soft colour with "Not sent", totals, the two rows of
  buttons, the hint; the menu with its number of items, categories, search, quantity 1 to 0 with a clear button, course, and cards with photo (or the fork), name, price, "Options" and a plus.
- Differs on purpose: the tax line is "Tax 8.875%", the real rate. The smaller buttons are drawn 36 and 40px high as in the picture and take a finger on 48px. The search field is 48px high, the keys
  of the quantity stand 8px apart for the same reason. The time the order was opened stands beside the waiter.
- Kept, not in the picture: Covers, Seat, Bill asked for, Give the whole bill free, Close bill, Print again, discounts with who gave them, Paid and Left to pay, the notice on a protected
  bill, the kitchen's question, "All served". Customer and Covers share one row below 860px height, so that the items keep their room.

**Order taking** (a new order)

- Matches: title and line, menu with "All" on the left, "Current order" on the right with the type, table, customer, lines with minus and plus, subtotal, discount, tax, total, the clear button and "Place order".
- Differs on purpose: "Not placed" stands where the picture has an order number, as there is none before it is placed. A Guests row for dine-in. The quantity's buttons are 48px to the
  finger. A tap on a line opens its seat, course and note. The discount's button opens today's window instead of a list, and is for the whole order only.
- Without a picture: an item that is sold out or costs something else now (said under the line, with "Use $12.00" and "Take it off"), a table that was taken, the manager's PIN, clearing,
  why the order cannot be placed yet, the old drawer, no connection.
- Below 860px height the title is left out (the tab says it) and the captions over the fields too.

**Delivery** (only its button is drawn)

- The window that asks for name, phone and address (`built/order-taking-delivery-window`); "Deliver to" stands where a dine-in order has its table, with the phone number and address under
  it (`built/order-taking-delivery`). On an open order they are a row under Customer with "Change" (`built/order-open-delivery`). My tables has a group "Delivery".
- Kitchen: "Delivery #99" and "For Lucia · Marco R." (`built/kitchen-delivery`). Receipt: "Deliver to", phone and address (`built/receipt-delivery`).
- With a Relay that is too old the button is off and a line under it says so (`built/order-taking-delivery-off`).

## Staff pages (`docs/design/staff/`)

Approved designs for HQ's staff directory and one person's details page, built 2026-12-31. Compared with the images again on 2027-01-02, in light, dark and on a phone (390px): row heights, times, labels and the title in the page are as drawn.

| Image           | App | Route / screen         | Status |
| --------------- | --- | ---------------------- | ------ |
| `staff-list`    | hq  | `/staff`               | built  |
| `staff-details` | hq  | `/staff/:membershipId` | built  |

**Staff list (`/staff`, `staff-list.png`)**

- Matches: four headline tiles (`Total staff`, `On shift now`, `On leave today`, `Open shifts this week`), status filter tabs with counts (`All`, `On shift`, `Not in yet`, `Off duty`, `On leave`), search box, job role select, table with avatar, role badge, job role & pay, today's shift/clock, status pill, and eye button opening `/staff/:membershipId`.
- Differs on purpose: inactive people live in an `Inactive` filter tab when any exist (excluded from `Total staff`, rather than mixed into `All`), PIN lockouts and `checks` from time entries remain visible in the Status cell, and a `Location` column appears when `All locations` is selected. A row with such a mark is higher, and its column wider, than drawn. A person's name opens their page too (on a phone the eye is off to the right; the table scrolls inside its card). Without `payroll:run` (business-wide), pay figures are omitted; without `staff:schedule | time:approve | payroll:run`, rota shift times, `Not in yet`, late minutes, and `Open shifts this week` are omitted. At a location whose Relay is behind (`relaysBehind`), nobody is marked `Not in yet` or late for a missing clock-in, and a banner says since when the clock is out of date.

**Staff details (`/staff/:membershipId`, `staff-details.png`)**

- Matches: profile card, `Job roles & pay` card (`Change` → `/staff/:membershipId/pay`), `Leave` card (`Open leave` → `/leave`), `This week` (`Orders`, `Tips`, `Attendance`, `Hours`), 7-day `Shifts` table (`Open timesheet`), `Recent activity`, `Back to staff`, and `Manage` (opens the existing Manage drawer, hidden when the person's role can do more than the reader's).
- Differs on purpose:
  - **Recent activity** lists up to 12 rows (the image has 5) and reads only from existing records that keep the person's `membershipId` (clock-ins/outs, breaks, orders opened, payments and refunds taken, bills moved or handed over, cash drawers opened). `"Sent to the kitchen"`, voids, and discounts are left out because those records store only a display name, not a `membershipId`, and names are never matched across people. Amounts require `payments:take` or `reports:read` (or `shifts:manage` for drawer floats), and guest names/phones/emails are never shown.
  - **Orders & Tips** count by `orders.opened_by_membership_id` and `payments.taken_by_membership_id` (same days and rules as `salesByStaff`, without mixing same-named staff).
  - **Leave balances** follow `GET /locations/:id/leave` (`staff:manage`, `time:approve`, or `payroll:run`); employment type, start date, payroll id, and pay rates require `payroll:run` business-wide; `Orders`/`Tips` require `reports:read`; `Attendance`/rota times require `staff:schedule | time:approve | payroll:run`.
  - When an all-locations member is opened with `All locations` selected and has no `homeLocationId`, the reader chooses a location to view their week and activity.
