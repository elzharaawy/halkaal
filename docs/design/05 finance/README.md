# Tably finance and reports designs (phase 5, slice 0)

Boards for the screens in `docs/phase-5-plan.md` that have no image yet, drawn in the same style as the inventory boards
(same tokens, HQ sidebar and top bar). Money is US dollars, tax is added on top and called "Tax"; there are no
discounts. The Figma images in `../02 HQ (continue)` stay the reference for the chart of accounts, journal entry, profit
and loss and balance sheet; `reports-hub` and `sales-summary` here replace the hub and sales summary there (which show
GBP, VAT and discounts).

## Contents

- `screens/` one PNG per board at 2x
- `source/` the static HTML of each board (open in a browser). Generated, not hand-edited.
- `tools/` the generator: `lib.mjs` (re-exports the inventory boards' shell and adds a dialog, a line chart and bars),
  `boards.mjs` (the boards), `render.mjs` (writes `source/` and `screens/`). Change a board in `boards.mjs`, then run
  `node "docs/design/05 finance/tools/render.mjs"` (needs `pnpm --filter @tably/hq exec playwright install chromium` once).

## Boards

| PNG | Screen | Slice |
|---|---|---|
| reports-hub | Reports index: sales, operations, inventory, finance; favourites; scheduled list | 1 |
| sales-summary | Net, orders, average, tips, refunds; per day against the previous period; by hour; by category; payments and tax | 1 |
| sales-by-item | Items sold, net, mix, recipe cost, margin, menu-engineering class | 2 |
| sales-by-staff | Orders, covers, net, average, tips, voids and refunds per person | 2 |
| kitchen-times | Ticket times per station, by hour; covers and table turns | 3 |
| voids-refunds | Voids and refunds with reasons, who and who approved | 3 |
| general-ledger | One account with a running balance | 4 |
| trial-balance | Every account's debit or credit balance, balanced | 4 |
| manual-entry | A manual entry over $500 waiting for a second approver | 5 |
| bank-payouts | Card clearing and cash in transit; Record card payout dialog (typed by hand) | 7 |
| sales-tax | Tax per rate and location for a month; payments recorded | 7 |
| tips-payout | Tips held, earned and owed per person; Pay out tips from the drawer | 7 |
| month-end | Checklist before locking, Posted after close, QuickBooks Online and CSV export | 8 |
| schedule-report | Schedule a report: cadence and members as recipients | 8 |
