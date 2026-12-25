# Tably loyalty: mockups for approval

**Drawn 2026-12-25. Nothing here is built.** Eight pictures for `docs/loyalty-plan.md`, which has the rules and the open questions. Same
tokens, HQ shell and terminal as the other boards. Every person and amount is made up; money is US dollars, tax is added on top.

| PNG                       | Screen                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `loyalty`                 | HQ › Customers › Loyalty: members, points not used yet, rewards used, what expires soon    |
| `loyalty-settings`        | HQ: points per $1, the reward, when points expire, the receipt, and what it gives away     |
| `customer-points`         | HQ: one customer's points, line by line, and points waiting for a bill on credit           |
| `terminal-loyalty-find`   | Terminal: find the guest by phone number, then use a reward or only earn                   |
| `terminal-loyalty-reward` | Terminal: the bill with a reward                                                           |
| `terminal-loyalty-split`  | Terminal: a split bill, points for each guest who pays                                     |
| `terminal-loyalty-refund` | Terminal: a refund, with the points given back and taken back                              |
| `receipt-loyalty`         | The receipt with its points                                                                |

The terminal boards follow one bill, #10482: $25.00, less a $5.00 reward, is $20.00 + $1.78 tax = $21.78. Dana had 140 points,
uses 100 and earns 20: 60 left. The split board is the same bill paid by two guests instead.

`screens/` has one PNG per board at 2x, `source/` its static HTML (generated). Change a board in `tools/boards.mjs`, then run
`node "docs/design/10 loyalty/tools/render.mjs"`.
