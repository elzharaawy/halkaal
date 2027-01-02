# Phase 10 progress

One short report per part. If work stops, continue from the first part that is not marked done.

| Part | What                                                                    | State |
| ---- | ----------------------------------------------------------------------- | ----- |
| 1    | The staff terminal: bill before payment, fast entry, floor totals       | Done  |
| 2    | Tables and waiters: move, join, move items, hand over, protect, COPY    | Done  |
| 3    | Cash control: cashier screen, old drawer, close from HQ, check payments | Done  |
| 4    | Kitchen and waiter: item states, alerts, "Can't make this", start page  | Done  |

**Publishing.** Update the database before the new API starts, and release Relay 0.1.11 last. Otherwise events of a Relay are set aside. The steps:
`docs/launch-checklist.md`, "Publishing an update: the order".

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

## Part 2: tables and waiters

Details and every choice: `docs/phase-10-plan.md`.

**What works**

- **Move a table.** "Move or hand over" on the order screen moves an open order to a free table. The kitchen screen shows the new table on the tickets it already has.
- **Join bills.** One open bill goes into another. Every item, discount and guest goes along, and the new total is exactly the two added up. The bill that went is marked "Joined into #14", not cancelled. Refused with a clear message when either bill
  has a payment or is being split.
- **Move items.** Chosen items, or part of a quantity, go to another open bill or to a free table as a new bill. A discount on the whole bill goes along by its share. Refused like joining.
- **Hand over.** The bill goes to another waiter. The floor, "My tables", the kitchen screen and the receipt show the new one; reports keep who opened it and who took each payment.
- **Protect other waiters' bills.** A setting per location, off. On, a colleague can look, print and mark the bill as asked for; anything else needs the permission or a manager's PIN, which opens the bill for 15 minutes.
- **COPY.** The first print of a paid receipt has no mark, every later one says COPY, on paper and on screen, also from another tablet. NOT PAID bills are as they were.
- **History.** HQ's order panel lists each move, join and handover, and each PIN that opened a bill: who, when and what.

Nothing is sent to the kitchen again, and nothing moves in stock, sales or the journal until a bill is paid. The same action sent twice is done once. Without the server the buttons are off.

**Where.** Terminal: order screen, split bill, receipt, floor. HQ: Settings > Waiters' bills (also from Locations), the order panel, the orders list, the live floor. Pictures: `docs/design/13 phase 10/` (`till-*`, `receipt-copied`, `kds-moved`, `hq-*`);
mockups in `screens/`.

**Permissions.** New: `orders:change_others`, "Change another waiter's bill", for Owner and Manager. The migration gives it to those roles, and to a business's own roles that may hire staff and void items, so they can still hire a manager.

**Migrations.** Postgres `0164_order_moves` (table `order_moves`; new empty columns on `orders`, `order_lines`, `kitchen_tickets`, `locations`) and `0165_order_moves_rules` (row-level security, insert-only, the new permission). Relay SQLite `0014_order_moves`. They only add.

**Relay.** In 0.1.11, prepared and not released. The API must be published before that Relay: an older cloud sets the new events aside. HQ warns beside the setting while a venue's Relay is older.

**Tests.** Lint, typecheck and build clean. 726 unit tests in 14 packages. API: 941 of 942 in the full run; the last one holds the exact list of what a manager may approve, which now has the new permission, and passes with it. Browser, on fresh databases: 85 of 85 in three parts, none on a second try. New: `order-moves.test.ts` (money, permissions, two tablets, sent twice), eight tests in `relay-sync.test.ts` (offline, a lost answer, quarantine, takeover), random item moves and joins in `money-agrees.test.ts` with everything else that moves money, `move-bills.spec.ts` (all six on the till, the kitchen screen and HQ), and a move, a split-off, a join and a handover on a real Relay in `relay-offline.spec.ts`. No test was weakened or skipped. One check changed on purpose: printing a paid receipt now keeps that it was printed.

**Decided by recommendation, for the owner to look at.** All 17 are in `docs/phase-10-plan.md` §10. The ones that matter most:

- Joining goes into the bill you choose; sales by staff count the joined items for whoever opened that bill.
- Moving a whole table is allowed when a part is paid or split: nothing on the bill changes.
- A line cut in two can differ by one cent of tax, because tax is worked out per line. Joining never changes a cent.
- Protection covers payments too. A venue with a cashier gives the cashier's role the permission.
- A manager's PIN opens the bill for 15 minutes, not for one tap.
- Receipts printed before this version are not known: the next print of an old bill has no COPY.
- Kitchen paper already printed keeps the old table.

### Corrected on 2026-12-30: one cent too much or too little

GitHub's random test found a bill of $0.02 that became two bills of $0.02 and $0.01.

- **Cause.** A bill always keeps at least a cent to pay. That cent was added when the bill was read, and depended on what else was on it. A move that left one bill with everything off added a cent; joining a bill whose last cent was kept that way lost one. Each discount on a cut line was also rounded by itself.
- **Now.** The discounts are shared out so that both bills keep a cent, and the last cent is written down before a bill changes company. Before tax the bills add up to exactly the original. Nothing changes for bills with more than a few cents left to pay, but for one odd cent of two or more discounts on a line that is cut.
- **Refused** (409 `NOTHING_LEFT_TO_PAY`): only moving items, and only when no way to share the discounts leaves each bill a cent. Joining is never refused for this.
- **Also.** The cloud and the Relay planned a move from another order of the lines than the bill shows, so an odd cent could change lines. Both use the bill's order now. Splitting a bill to pay it in parts did not have the fault.
- **Tests.** The case from GitHub, whole items, joining, the same bills in the cloud and on a real Relay, and random moves and joins one after another. The random tests print their seed and the command to run a failure again. One older test expected the cent too much (two bills of a cent from one cent); it now expects the refusal. Lint, typecheck and build clean; 731 unit tests in 14 packages; API 943 of 943; browser, on fresh databases: 85 of 85 in three parts, none on a second try. The random tests also ran 380,000 cases.

## Part 3: cash control

Details and every choice: `docs/phase-10-plan.md`, part 3. A location keeps one open drawer; there is none per cashier.

**What works**

- **Cashier screen.** On the till, a manager sees the open shift, its payments by method, cash in and out, and the bills not paid yet. Totals are dots until Show is pressed; until then the server does not send them. Leaving the screen hides them again.
- **Old shift.** When the drawer of an earlier trading day is still open, the till says so and takes no new order, takeaway or online order until it is closed. Bills already open can still be changed and paid.
- **Close from HQ.** Live shifts has "Close drawer…": the counted cash, the difference, a reason. It posts the same journal entries as closing on the till, with the name of whoever closed it, once.
- **Without the Relay.** A tablet cut off from its Relay shows the same notice but takes new orders: nobody could close the drawer. The Relay takes them when it is back.
- **Check payments.** A setting per location, off. On, a payment a waiter takes shows "To check" until a manager confirms it or reports a problem, on the till. The payment, the bill and the journal never change.

**Closing from HQ at a Relay location.** The Relay holds the drawer, so HQ only asks it. The Relay closes its own drawer, if it still holds exactly what HQ showed, and its ordinary events close it in the cloud and post the entries. If the drawer took money meanwhile, or the till was first, it is refused and HQ says why. An offline Relay cannot be asked: the drawer is closed on the till. The table of what can go wrong is in the plan, §4.

**Where.** Terminal: floor, "Cashier", "Check payments". HQ: Operations > Live shifts, Settings > Waiters' bills, the payments report, the order panel. Pictures: `docs/design/13 phase 10/` (`till-cashier-*`, `till-old-drawer`, `till-check-payments`, `hq-close-drawer`, `hq-check-setting`, `hq-payments-check`).

**Permissions.** New, for Owner and Manager: `shifts:cashier` ("See the cashier screen and its totals") and `payments:confirm` ("Confirm a payment a waiter took"). A business's own roles that may hire staff and void items get `payments:confirm`, and `shifts:cashier` only when they may run the cash drawer as well. Closing from HQ uses "Run the cash drawer".

**Migrations.** Postgres `0168_cash_control` (tables `payment_checks`, `hq_shift_closes`; columns `payments.to_check`, `locations.check_payments`, both off) and `0169_cash_control_rules` (row-level security, insert-only, the new permissions). `0170_cashier_screen_roles` corrects 0169: it takes `shifts:cashier` from own roles without `shifts:manage`. Relay SQLite `0015_cash_control`. Apart from that correction they only add.

**Relay.** In 0.1.11, prepared and not released. The API must be published before that Relay. HQ refuses to close the drawer of an older one and says so beside the setting.

**Tests.** Lint, typecheck and build clean. 784 unit tests in 14 packages. API: 1,004 of 1,004. Browser, all in one run on one fresh database: 111 of 111, none on a second try. New: `cash-control.test.ts` in the API (permissions, two people at once, other venues and businesses, the same entries as the till) and in `pos-core`; seven tests of a real Relay against the API in `relay-sync.test.ts` (closing from HQ, a lost answer, a drawer that changed, offline, checks, takeover); an earlier day's drawer with online and table orders, in the cloud and on the Relay, and on a tablet without its Relay (since the review it takes orders there, tested against a real Relay); `cash-control.spec.ts` (all four, on the till and in HQ); and the cashier screen and a drawer closed from HQ on a real Relay in `relay-offline.spec.ts`. The staging rehearsal passes. No test was weakened or skipped. One check changed on purpose: the page Waiters' bills has two settings now, so its test names the one it turns on.

**Decided by recommendation, for the owner to look at.** All 15 are in `docs/phase-10-plan.md`, part 3 §8. The ones that matter most:

- A drawer is old from the hour the trading day changes (4 am unless the location says otherwise). A bar open past that hour sets it later under Locations.
- Without any open drawer orders go on as before; only a drawer left open stops them.
- Show also tells what should be in the drawer, like the X report. Whoever counts should not press it first.
- HQ takes one amount, not the number of each note, and always asks for a reason, also when the drawer is exact.
- Nobody confirms a payment they took, and a manager's own payments need no check.
- A payment nobody checked leaves the till's list after 31 days and stays "To check" in HQ.

## Part 4: kitchen and waiter

Details and every choice: `docs/phase-10-plan.md`, part 4.

**What works**

- **Preparing, ready, served.** On the kitchen screen a tap takes an item from sent to preparing to ready, and an arrow beside it takes the last step back. Bump makes everything left ready. A ticket is done when nothing on it is left to make, also when its last open item is voided. On the till every sent item says Sent, Preparing, Ready or Served with its time; a waiter marks one item or all ready ones as served, and can take it back.
- **Alert.** The till of the table's waiter shows "Ready to serve" with the table and the items, and chimes once per item. Amber after 5 minutes, red after 10; from red it chimes every 30 seconds until the item is served or silenced. Takeaway and online orders alert everybody signed in. The floor plan marks the table for everybody.
- **"Can't make this".** The kitchen asks, with a reason, and can mark the item sold out in the same step. The waiter answers "Take it off the bill" or "Keep it"; the kitchen can take its question back. Taking it off is the ordinary void: the question stands in for the manager's PIN for that one item. Voids and refunds, the audit inbox, the order panel and the X and Z report say that the kitchen asked. On a paid bill the till says that a refund is needed.
- **Start page.** The kitchen screen has a card per station, and one for tickets without a station: new, preparing, ready, urgent. A tap opens that board, "Stations" leads back. A screen that remembers a station opens on it.
- **Failed prints.** At a Relay location the floor shows "Failed prints (n)" while something failed: the printer, what it was, the order, the time and the error. Retry one or all. A kitchen ticket says PRINTED LATE and is in the reprint report with the waiter's name.

**What does not change.** A tap or "served" does not raise the bill's version, post an entry or take stock; a test compares the bill, the journal and the stock before and after. The line keeps its status pending, sent or void. The kitchen times report, "ready" e-mails and HQ's live floor go by the items now and give the same answers for a bumped ticket.

**Without the Relay.** With the internet down all of it works on the Relay. A tablet cut off from its Relay shows the last known states; the buttons are off and one line says why.

**Where.** Kitchen screen: the start page and the board. Terminal: every screen (the bar), the order screen, Floor > "Failed prints". HQ: the voids report, the audit inbox, the order panel, the live floor. Pictures: `docs/design/13 phase 10/` (`kds-start`, `kds-items`, `kds-cant-make`, `till-ready*`, `till-kitchen-list`, `till-cant-make`, `till-taken-off`, `till-failed-prints`, `hq-voids-kitchen`).

**Permissions.** None new. A kitchen screen needs no sign-in; its own name is kept with what it asks.

**Migrations.** Postgres `0171_kitchen_states` (columns `order_lines.kitchen` and `order_lines.void_asked_by_name`, an index on `kitchen_tickets`) and `0172_kitchen_states_before` (items on open bills whose ticket was bumped before count as ready and served then; closed bills are not touched). Relay SQLite `0016_kitchen_states`, the same for its own bills. `0017_kitchen_states_list` repairs what 0016 writes with the SQLite of Node 24: an order's items as text instead of a list; no other order is touched. No new table. They only add.

**Relay.** In 0.1.11, prepared and not released. The API must be published before that Relay: an older API does not know the event `ticket.items_changed`. An older Relay goes on: its bump marks the ticket's items ready in the cloud.

**Tests.** Lint, typecheck and build clean. 815 unit tests in 14 packages. API: 1,036 of 1,036. Browser, all in one run on one fresh database: 112 of 112, two of them on a second try (`storefront.spec.ts` table orders, `terminal.spec.ts`): another test suite used the same database server and its disk stalled for two minutes; both pass at once when repeated without retries. New: `kitchen-states.test.ts` in the API (every state and undo, two screens at once, the same request twice, voids, moves, joins and cuts, paid bills, other locations; the bill, its version, the journal and the stock before and after), `kitchen.test.ts` in `pos-core`, `kitchen-feed.test.ts` on the till, `kitchen-before.test.ts` on the Relay (bills from before the update); ten tests of a real Relay against the API in `relay-sync.test.ts` (offline then sync, a lost answer, a held event, an older Relay, a replaced one, failed prints from two tills); `kitchen-waiter.spec.ts` in the browser, from sending an order to the voids report; and a failed print printed again from the till on a real Relay in `relay-offline.spec.ts`. The staging rehearsal passes. No test was weakened or skipped. Two browser tests changed on purpose: the kitchen screen opens on its start page now, so they choose "All stations" first.

**Decided by recommendation, for the owner to look at.** All 16 are in `docs/phase-10-plan.md`, part 4 §10. The ones that matter most:

- A venue without a kitchen screen sees "Sent", as before, and gets no alerts: only the kitchen can say that food is ready.
- Food that was ready before somebody signed in gives them no alert, only the mark on the floor. A question of the kitchen does, because it waits for an answer.
- Bump leaves an item with an open question; the ticket stays until it is answered.
- "Take it off the bill" asks nothing more. The item can be ordered again.
- An item stays sold out when the kitchen takes its question back or the waiter keeps it; the "86" list brings it back.
- Failed prints of earlier days are not on the till, only on the venue PC.

## HQ kitchen pages (designs of 2026-12-31, `docs/design/kitchen/`)

**Replaced on 2027-01-02**: the three pages show the kitchen screen's own board, in its three steps and words (`docs/repair-settings-kitchen-plan.md`, part 4). What is written here about a Relay, earlier days and the
rights still holds; "Mark served" is on Kitchen stations now.

Not a part of the phase's plan; asked for on 2027-01-01. Three pages in a new sidebar module, Kitchen, after Menus. Everybody who may use the till (`pos:use`) has them, for one location at a time.

- **Kitchen orders** (`/kitchen/orders`). New, Preparing, Ready to serve. One button moves a ticket on: Start cooking, Mark ready, Mark served. Filter by station.
- **Kitchen display** (`/kitchen/display`). Large tickets, oldest first, with a running timer: green, amber from 10 minutes, red from 15. Bump, Recall last bumped, full screen.
- **Kitchen stations** (`/kitchen`). Active, ready, late and average time; a card per station; what needs attention, with the order; what is sold out, with "Back on".

**What does not change.** HQ's buttons are the kitchen screen's own taps by another person: no bill version, entry or stock changes. Served items carry the name of whoever is signed in to HQ.

**With a Relay.** Only the Relay changes its tickets, so HQ asks it: the button says "Sending to the kitchen…" until the change is back, a few seconds, up to 15 for the first tap. No answer within a minute = nothing changed, and the ticket says so.
It needs Relay 0.1.11 (prepared, not released); at a location with an older Relay, or one that cannot be reached, the pages only show, and say why.

**When a Relay is replaced** (2027-01-01), the new one also takes over bills that were paid before their food was done. Before, such a ticket stayed in HQ and was on no kitchen screen. Details: `docs/relay-plan.md`, "Paid bills whose food is not
finished".

**Tickets of earlier days** that nobody finished stand apart, under "From earlier days", and are in none of today's figures.

**Migrations.** Postgres `0173_hq_kitchen` (table `hq_kitchen_commands`, column `relay_streams.kitchen_watched_at`) and `0174_hq_kitchen_rules` (row-level security and rights). They only add. The Relay needs none.

**Tests.** 834 unit tests in 14 packages (Node 24). API: 1,049 tests; five of them (`cash-control.test.ts`, `relay-sync.test.ts`, parts 3 and 4) go by the calendar day or a clock set ahead and can fail between 00:00 and 04:00 UTC; the same files pass after it. Browser: 114 tests, all in one run on one fresh database, done twice. The first time 113 passed at once; the other was the new width check, which waited too short and then found a station card that was too wide (both put right). The second time 109 passed at once, 2 on a second try (`fast-till.spec.ts`, `storefront.spec.ts` table orders), and 3 failed (`fixed-assets`, `invoices`, `money-lists`): they make a venue in New York, and on the first day of a month, from 04:00 to 09:00 UTC, it is still last month there while HQ goes by London. Both groups, and a sixth test like the five, were put right on 2027-01-01 in the tests only: they go by the venue's own trading day now. New: `hq-kitchen.test.ts`, "taps in HQ" in `relay-sync.test.ts` with a real Relay (a lost answer, a restart, an old Relay, no answer), `lib/kitchen.test.ts` with the designs' own data, and `e2e/kitchen-pages.spec.ts` (every button, with and without a real Relay, and the width of each page from 390 to 1280px).
