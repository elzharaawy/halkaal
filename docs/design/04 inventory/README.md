# Tably inventory and purchasing designs (phase 4, slice 0)

Boards for the screens in `docs/phase-4-plan.md`, drawn in the same style as the launch screens (same tokens, HQ sidebar and top bar, tablet browser frame). Money is US dollars; purchase tax is part of an item's cost and there is nothing to reclaim.

## Contents

- `screens/` one PNG per board at 2x
- `source/` the static HTML of each board (open in a browser). Generated, not hand-edited; the colours are the tokens of `../03 launch screens/tokens.json`.
- `tools/` the generator: `lib.mjs` (shell, tokens, components), `boards.mjs` (the boards), `render.mjs` (writes `source/` and `screens/`). Change a board in `boards.mjs`, then run `node "docs/design/04 inventory/tools/render.mjs"` (needs `pnpm --filter @tably/hq exec playwright install chromium` once).

## Boards

| PNG | Source | Size | Slice |
|---|---|---|---|
| inventory-items | inventory-items.html | 1440×900 | 1 |
| inventory-item-detail | inventory-item-detail.html | 1440×900 | 1 |
| suppliers | suppliers.html | 1440×900 | 3 |
| purchase-orders | purchase-orders.html | 1440×900 | 4 |
| purchase-order-detail | purchase-order-detail.html | 1440×900 | 4 |
| receive-goods | receive-goods.html | 1194×834 (tablet browser) | 4 |
| first-count | first-count.html | 1440×900 | 2 |
| count-blind | count-blind.html | 1194×834 (tablet browser) | 7 |
| count-review | count-review.html | 1440×900 | 7 |
| recipe | recipe.html | 1440×900 | 5 |
| waste | waste.html | 1440×900 | 6 |
| inventory-reports | inventory-reports.html | 1440×900 | 8 |
| needs-attention | needs-attention.html | 1440×900 | 8 |
