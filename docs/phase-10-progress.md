# Phase 10 progress

One short report per part. If work stops, continue from the first part that is not marked done.

| Part | What                                                              | State |
| ---- | ----------------------------------------------------------------- | ----- |
| 1    | The staff terminal: bill before payment, fast entry, floor totals | Done  |

## Part 1: the staff terminal

**What works**

- **Print bill.** An open order with everything sent and money left to pay has a "Print bill" button. It opens the receipt screen as "Bill": the paper says NOT PAID and shows the balance due, on the screen, in the browser's
  print and on the Relay's printer. Print also marks the bill as asked for, so the table changes colour on the floor. Back returns to the order. The receipt of a paid bill is as it was.
- **Fast entry.** "Find an item" finds items in all categories by any part of the name, in any order, with or without accents. The number pad sets how many: 1, 2, tap the item, and 12 are added; then it is 1 again. The
  most is 99. An item with options opens them with that quantity filled in. Both work while the tablet is offline.
- **Floor plan.** Every busy table shows its total, guests and minutes. A long name or amount takes a smaller size, never below 13px, so it stays inside a small round table.

**Where.** The terminal: order screen, receipt screen, floor plan. Pictures: `docs/design/13 phase 10/`.

**Permissions.** None new. Whoever may take orders may print the bill.

**Migrations.** None.

**Relay.** The paper's NOT PAID is in 0.1.11, prepared and not released. A Relay venue gets its till from the Relay, so all three parts reach it with that version and not before.

**Tests.** Lint, typecheck and build clean; 695 unit tests in 14 packages; API 915 of 915; browser, on fresh databases: 84 of 84 in three parts. New: `fast-till.spec.ts` (cloud: all three, with the size of the text on a round table and smaller
tablets), more steps in `relay-offline.spec.ts` (search and pad with the Relay stopped, the bill on a real Relay's printer, the floor), and tests for each in the terminal, the Relay, the API and the shared packages. Two browser tests (a menu photo, table
orders) ran out of time while this PC was overloaded and passed on their second try; run again alone, without retries, both passed at once. No test was weakened or skipped.

**Decided by recommendation, for the owner to look at**

- When a part was already paid, the paper says NOT PAID IN FULL, lists what was paid and shows what is left. NOT PAID alone would be wrong there.
- Looking at the bill changes nothing; only Print marks it as asked for and keeps the second currency's rate.
- If the bill was paid on another tablet meanwhile, Print prints nothing and shows the receipt as it is now.
- Print bill needs the Relay at a Relay venue, like Split and Pay: offline the amounts could be out of date.
- The pad is one row of keys, and two rows on a tablet held upright. It also goes back to 1 when the options are cancelled.
- What was typed in the search stays after a tap, so more of the same can be added. Choosing a category clears it.
- A third digit that would go over 99 is ignored.
