# Tably subscription and storefront designs (phase 7, slice 0)

Boards for the screens in `docs/phase-7-plan.md`, drawn in the same style as the finance and staff boards (same tokens,
HQ sidebar and top bar, the terminal's tablet shell) plus a guest-site shell for the public storefront. Money is US
dollars with tax added on top. Card details are only ever typed into the payment processor's own fields or pages;
Tably never shows or stores a card number. Plan prices on these boards are examples: real prices are set by Tably
before billing goes live (plan §14.5).

## Contents

- `screens/` one PNG per board at 2x
- `source/` the static HTML of each board (open in a browser). Generated, not hand-edited.
- `tools/` the generator: `lib.mjs` (re-exports the finance boards' pieces and adds the guest-site and phone shells),
  `boards.mjs` (the boards), `render.mjs` (writes `source/` and `screens/`). Change a board in `boards.mjs`, then run
  `node "docs/design/07 storefront/tools/render.mjs"` (needs `pnpm --filter @tably/hq exec playwright install chromium` once).

## Boards

| PNG | Screen | Slice |
|---|---|---|
| plan-billing | Settings > Plan & billing: plan, trial, locations used, next charge, invoices, what the plan includes | 1-2 |
| change-plan | Change plan dialog: plans per location per month, continue to the processor's page | 2 |
| billing-read-only | HQ read-only after the grace period: banner with Pay the bill and Export data; what keeps working | 2 |
| storefront-settings | A location's storefront: web address, pickup time, capacity, tips, opening hours | 3 |
| payments-account | Settings > Payments: the business's processor account, test mode, how the money moves | 5 |
| store-menu | The guest's location page: categories, items, basket with tax and pickup time | 3-4 |
| store-checkout | Checkout: name, contact, pickup, the processor's card fields | 6 |
| store-status | The guest's order status page (phone) | 6 |
| online-orders | HQ Online orders: today, in the kitchen, awaiting payment, refunded | 6 |
| kds-online | Kitchen display: online tickets marked with the pickup time, the pause switch | 6 |
