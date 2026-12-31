# Phase 10 plan

Progress and results: `docs/phase-10-progress.md`. Part 1 (bill before payment, fast entry, floor totals) needed no plan. This file has the details of parts 2 and 3.

## Part 2: tables and waiters

Status: written 2026-12-30, built without waiting for approval as the owner asked. Every choice made here is listed in §10. Mockups: `docs/design/13 phase 10/screens/`.

### 1. Goal

A waiter can move an order to a free table, join two bills, move items between bills, and give a bill to a colleague. A venue can protect each waiter's bills from the others. A receipt printed twice says COPY.

What holds for all of it:

- **Moving changes where things are, never what they come to.** No item is made, dropped, priced again, or sent to the kitchen again. Nothing is posted; no stock moves. A sale posts when a bill is paid, as before.
- Who did it and when is kept, one record per action, never changed.
- Sent twice, done once. Every action has an id made by the tablet when its dialog opens. The same id with the same content answers what it did; with other content it is 409 `MOVE_EXISTS`.
- Both bills' versions go along. Somebody else changed one of them: 409 `VERSION_CONFLICT`, nothing done.
- They need the server. On a tablet that cannot reach it, or whose changes are still waiting, the buttons are off.

### 2. The rules that refuse

| Code                  | When                                                                               | Move table | Join | Move items | Hand over |
| --------------------- | ---------------------------------------------------------------------------------- | ---------- | ---- | ---------- | --------- |
| `ORDER_CLOSED`        | A bill is paid, cancelled or was joined into another (the message names it)        | yes        | yes  | yes        | yes       |
| `HAS_PAYMENTS`        | A bill has a payment                                                               | no         | yes  | yes        | no        |
| `BILL_IS_SPLIT`       | A bill is being split on a tablet                                                  | no         | yes  | yes        | no        |
| `ONLINE_ORDER`        | A bill is an online order: the guest follows it by its own number                  | –          | yes  | yes        | no        |
| `TABLE_OCCUPIED`      | The table has an open bill (its id comes along)                                    | yes        | –    | yes        | –         |
| `NOT_AT_A_TABLE`      | A takeaway has no table to move from                                               | yes        | –    | –          | –         |
| `SAME_BILL`           | Both are the same bill                                                             | –          | yes  | yes        | –         |
| `WHOLE_BILL`          | Everything on the bill was chosen: move the table or join the bills                | –          | –    | yes        | –         |
| `NOT_YOUR_BILL`       | Protected, and neither the permission nor a PIN (§6)                               | yes        | yes  | yes        | yes       |
| `NOTHING_LEFT_TO_PAY` | Discounts leave too few cents: one of the two bills would have nothing to pay (§4) | –          | –    | yes        | –         |

### 3. Join two bills

The bill you are on goes into the one you choose. All its lines go, also the void ones and those not sent yet. The other bill keeps its number, table, area, opener and waiter.

- The bill that went is closed as `void` with `merged_into` (id and number). It has no lines left. HQ says "Joined into #14", not "Cancelled".
- Guests add up (at most 100). Both notes are kept. The customer is the one of the bill that stays, else the other's. "Bill asked for" is taken back.
- Seats of the lines that arrive are moved up past the ones in use, so seat 1 of one bill is not seat 1 of the other. Past seat 20 a line is shared.
- Tickets go along: the kitchen screen shows the other table. Printed kitchen tickets are not printed again.

### 4. Discounts when lines move

A discount on one item goes with it. A discount on the **whole bill** is worked out from the bill, so it would change when lines come and go. So the lines that leave a bill take their share of it along, as it is at that moment, to the cent:

- `order_lines.carried` is `{ apart, shares }`. `shares` is a list of `{ given, on: 'bill' | 'item', amountMinor, quantity }`: `given` is the discount as it was given, `quantity` how many were charged for then.
- A line with `apart: true` has no share in the whole-bill discount of the bill it is on now, also when its list is empty. So the bill that stays keeps exactly the discount it had, and new items on it get its % as before.
- When fewer are charged for later (void, given free), the share gets smaller with them. It never grows.
- **Join**: only the lines that arrive carry something. Nothing changes for the lines that were there. Items, discounts, tax and total are exactly the two bills added up.
- **Move items**: the lines that stay carry their shares too; a $ amount off the bill is then used up. A % stays for what is ordered later, and its staff limit goes down by what it has given.
- Part of a quantity: the line is cut in two. Its own discount and shares are divided to the cent. What is charged for moves before what was given free. Tax is worked out per line, so a line cut in two can differ by a cent of tax.
- **Before tax, the bills after a move are exactly the bills before it**, never a cent more or less, and no line or bill is below zero. The parts of a cut line are worked out together. When a bill would be left with nothing to pay, a cent of a discount changes places with the other bill (`keepACent`), only between items that discount counts for, and each discount stays what it was. It is refused (`NOTHING_LEFT_TO_PAY`, nothing changed) only when no such way exists: one cent is left for two bills, or the discount does not count for anything on the other bill (a food discount and only alcohol there).
- The cent a bill always keeps depends on what else is on it, so a move or a join writes it down on its line first (`settleCent`), on both bills.
- Odd cents go by the place of a line, so the cloud and the Relay both plan from the order the bill shows (course, time, id).
- A new discount on the whole bill replaces what its lines carry; taking the bill's discount off takes those off too.
- The books, the discount report, the X and Z reports and the receipt count carried shares under the discount they came from.

### 5. Move items

Chosen lines, each with a quantity, go to another open bill, or to a free table as a new bill.

- The new bill gets its own number, is opened by whoever does it, and belongs to the waiter of the bill the items came from. You say how many guests go along (at least 1); the first bill loses as many, never below 1.
- Void lines stay. Seats are cleared: they belong to the first table.
- A ticket whose lines all go moves with them. One whose lines only partly go is cut in two: the new part keeps the time it was sent and whether it is done, and `split_from_id` names the first. It counts once in the kitchen's times and in "done today".

### 6. Protect other waiters' bills

`locations.protect_waiter_bills`, off by default, set in HQ > Locations by `location:manage`. New permission **`orders:change_others`**, "Change another waiter's bill": Owner and Manager.

- Whose bill it is: `orders.server_membership_id`, else who opened it.
- On: any change to another waiter's bill is 403 `NOT_YOUR_BILL` without the permission. That is items, sending, guests, note, customer, discounts, free items, void, cancel, splitting, payment, moving, joining (both bills) and handing over.
- Always allowed: looking, the bill and receipt, "bill asked for", accepting guests' orders from the table, and online orders.
- **A manager's PIN opens the bill** for that person for 15 minutes: `POST /orders/:id/unlock { approval }`. One PIN, then the work; not one for every tap. It is kept in the same record as the moves. A handover ends it.
- Offline the tablet follows the last setting it heard. A change queued by whoever was the waiter then is still taken after a handover.

### 7. Hand over

`POST /orders/:id/hand-over { membershipId }`: somebody active who may take orders at this venue. The floor, "My tables", the kitchen screen and the bill show the new waiter. `opened_by` never changes, so sales by staff stay with who opened it, and tips with who took each payment. HQ's order panel shows both.

### 8. COPY

`orders.receipt_printed_at` is set by the first print of a **paid** receipt. Every later print says COPY at the top, on paper and on the screen that prints. Two tablets at once: one is the first. The same print sent again (`printId`) stays the first. A bill that is not paid has no COPY and leaves nothing. "Print again" of a failed job on the venue PC sends the same paper as it was.

### 9. Where it is

- **Rules**: `packages/pos-core/src/moves.ts` (plans for join, move items, protection), `discounts.ts` (carried shares). The API and the Relay call the same.
- **API**: `POST /orders/:id/move`, `/merge`, `/move-items`, `/hand-over`, `/unlock`; `PATCH /orders/:id { split }`; `POST /orders/:id/receipt/printing { printId }`; `PATCH /locations/:id { protectWaiterBills }`. The menu for a till carries `protectWaiterBills`.
- **Tables**: `order_moves` (insert-only, RLS; kinds `table`, `merge`, `items`, `hand_over`, `unlock`). New columns, all empty or off: `locations.protect_waiter_bills`; `orders.server_membership_id`, `server_name`, `merged_into`, `split_at`, `receipt_printed_at`, `receipt_print_id`; `order_lines.carried`; `kitchen_tickets.split_from_id`. On the Relay: `live_order_moves`, `live_tickets.split_from_id`.
- **Locks in the cloud**: table, then the bills by id, then tickets. Moving to a table also relies on the one-open-order index.
- **Sync**: events `order.moved`, `order.merged`, `order.items_moved`, `order.handed_over`, `order.unlocked`, `receipt.printed`. One that touches two bills carries both, applied together or not at all. When either bill has an event in quarantine it waits behind it, and so do later events of both; replay takes them in order.
- **Relay 0.1.11**, not released. HQ says so beside the setting when a venue's Relay is older.

### 10. Choices made

1. Joining goes **into** the bill you choose; that one keeps its number, opener and waiter. So sales by staff count the joined bill for its opener.
2. A joined bill keeps its number, with no items, marked "Joined into #14". Numbers have no gap nobody can explain.
3. Move table is allowed with payments or a split: nothing on the bill changes.
4. A split lives on one tablet. The bill is marked when Split bill opens and unmarked with Back, unless a part was paid. If a tablet broke meanwhile: open Split bill on another one and go back.
5. Moving every item is refused, with a pointer to the right button, so no empty bill is left on a table.
6. A discount on the whole bill goes along by its share (§4). The other way, giving it again by hand, could change a total.
7. Protection includes payments, because a payment changes the bill. A venue with a cashier gives a copied role the permission.
8. A manager's PIN opens a bill for 15 minutes, not one tap.
9. Own roles that may hire staff and void items get the new permission too; else they could no longer hire a manager.
10. A change queued on an offline tablet for a bill that was joined meanwhile is refused and shown there with the bill's new number. It is not added to the other bill by itself: that could send items somebody has not finished.
11. Receipts printed before this version are not known: the next print of an old bill has no COPY.
12. Kitchen paper already printed keeps the old table. The screen follows. "Print again" gives a new ticket when a kitchen without a screen needs one.
13. The receipt names the waiter who has the bill now, not who opened it.
14. The setting has a page of its own, HQ > Settings > Waiters' bills, reached from the locations list like Labour rules and Storefront. The mockup only showed the card.
15. The list of bills to join does not say beforehand which ones are part paid or split: the floor does not carry that. Choosing one says so at once, and the button stays off.
16. After joining, the till opens the bill that was kept. A tablet that still had the other one open says where it went, with a button to open it.
17. "Bill asked for" stays allowed on a protected bill, like printing: a colleague may pass the wish on.

## Part 3: cash control

Status: written and built 2026-12-31. The owner asked for no drawer per cashier: **a location keeps one open drawer**. Choices made here are in §8. Pictures of the built screens: `docs/design/13 phase 10/`.

### 1. What holds for all of it

- No new kind of money. Nothing here posts an entry of its own; a drawer closed from HQ posts what closing on the till posts.
- The rules are in `packages/pos-core/src/cash-control.ts`. The cloud and the Relay both call them.
- Whoever changes the drawer is the one that holds it: the cloud, or the location's Relay. Never both.

### 2. The cashier screen

`GET /locations/:id/cashier?totals=1`, new permission **`shifts:cashier`** ("See the cashier screen and its totals": Owner, Manager). On the till: Floor > Cashier.

- It shows the open shift, its payments by method, tips and refunds, cash in and out, and the bills not paid yet.
- **Totals are not sent until somebody presses Show.** Without it the answer has `totals: null` and no sum per method. Leaving the screen hides them again.
- The figures are the X report's (`shiftReport`), so the two cannot differ. Show also tells what the drawer should hold.
- One cash movement and one unpaid bill show their own amount without Show: the drawer screen and the floor already do.

### 3. A drawer from an earlier trading day

`drawerDay` gives the trading day a drawer was opened on and the moment that day ends (`until`), on the location's clock and its day change. After that the drawer is **old**.

- Refused with 409 `OLD_SHIFT_OPEN`: a new order (table or takeaway), accepting an online order, and accepting a request from the table when it would open a bill.
- Still allowed: everything on a bill already open (items, sending, moving, splitting, paying), and requests from a table that has one.
- No open drawer at all: orders are taken as before, only cash payments need one.
- The till shows why, with a button to the cash drawer, and its buttons for new orders are off. The floor carries `drawer: { day, until, old }`; `old` is the server's clock.
- **A tablet cut off from its Relay only warns.** The notice stays (it goes by `until`), but new orders are taken: nobody can close that drawer until the Relay is back or replaced, and a venue must be able to serve. The Relay takes those orders when they arrive, drawer or not. Once the tablet reaches its Relay again, the next new order waits for the drawer.

### 4. Closing a drawer from HQ

HQ > Live shifts > "Close drawer…", permission `shifts:manage` ("Run the cash drawer"), for the locations somebody has. They type the cash that was counted, see the difference, and give a reason. `POST /shifts/:id/close-from-hq { id, countedMinor, reason, seen }`.

`seen` is what the form showed: what should be in the drawer, and the till's count if there was one. When the drawer has changed since, nothing is closed (409 `DRAWER_CHANGED`) and the form shows the new figures.

**A location in the cloud.** One transaction: the drawer is locked, counted and closed, and `postDrawerClose` posts the over or short and the takings, the same function the till uses.

**A location with a Relay.** The Relay holds the drawer, so the cloud never closes it by itself. It asks:

1. HQ writes the request (`hq_shift_closes`, status `waiting`) and answers 202. The drawer stays open everywhere.
2. The Relay gets it in the answer to its next batch, usually within seconds, at most half a minute.
3. The Relay looks at **its own** drawer. It closes it only when it is open and holds exactly what HQ saw, once per request id, in one transaction with its events.
4. Its ordinary `shift.counted` and `shift.closed` events go up. They close the drawer in the cloud and post the entries, as after closing on the till. Only then is the request `done`.
5. When the drawer took money meanwhile, was closed on the till, or does not match, the Relay refuses and HQ shows why. Nobody's figures are overwritten.

So the two never disagree about the cash: there is one count, made on one drawer, and the cloud's copy comes from it.

| What can go wrong                            | What happens                                                                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| The Relay is offline (unseen for 2 minutes)  | 409 `RELAY_OFFLINE`: close it on the till. HQ has no button then                                                                        |
| It goes offline after the request            | The request ends after 5 minutes. HQ says it was not closed, or, when the Relay had already collected it, that it has not said yet      |
| The internet drops after the Relay closed it | Its events wait in the queue. HQ shows the drawer open until they arrive; then it is closed, with the time and the figures of the Relay |
| The till sells for cash at the same moment   | The Relay's figures no longer match what HQ saw: refused                                                                                |
| The till closes it at the same moment        | One of the two is first. The other is told that it is closed                                                                            |
| Two people in HQ                             | One request at a time per drawer: 409 `CLOSE_WAITING` on a Relay, 409 `SHIFT_CLOSED` in the cloud                                       |
| The same form sent twice, or a lost answer   | Closed once: the form makes the id                                                                                                      |
| Events of this drawer are held in quarantine | 409 `SYNC_PROBLEMS`: HQ's figures would be wrong. Settle them under Devices > Sync problems first                                       |
| A Relay older than 0.1.11                    | 409 `RELAY_TOO_OLD`                                                                                                                     |

Who closed it is on the shift (`closed_by_name`) and with the reason on the request. Live shifts lists it as "Closed in HQ: …". A closed shift never changes (trigger), and only one request per drawer can be `done` (unique index).

### 5. Checking payments

`locations.check_payments`, off by default, set in HQ > Settings > Waiters' bills by `location:manage`. New permission **`payments:confirm`** ("Confirm a payment a waiter took": Owner, Manager).

- On: a payment taken by somebody without that permission is marked `payments.to_check` when it is made. The mark never changes afterwards.
- On the till, Floor > "Check payments (n)": **Confirm**, or **Problem** with a note. `POST /payments/:id/check { id, outcome, note }`.
- Each answer is a row of `payment_checks` (insert-only): a payment waits, has a problem, or is checked. A problem can still be settled with Confirm; a confirmed payment is final.
- **It is a check only.** The payment, the bill, the drawer and the journal stay exactly as they are. Money that is really missing is put right with a refund, or shows when the drawer is counted.
- Nobody checks a payment they took (403 `OWN_PAYMENT`). When two people answer at once the second is told who was first (409 `ALREADY_CHECKED`).
- The bill's payments, closed bills on the till, HQ's payments report (with a filter) and the order panel show it. HQ only looks.

### 6. Offline and the Relay

The cashier screen, an old drawer and checking payments work on the Relay with the internet down. A tablet cut off from its Relay shows neither the cashier screen nor the list to check: its figures could be out of date.

The Relay sends `payment.checked`, `payment.captured` with `toCheck`, and `shift.closed` with `hqCloseId`. A replacing Relay gets the checks in the takeover. A cloud older than this does not know them, so **the API is published before the Relay**.

### 7. Where it is

- **Rules**: `packages/pos-core/src/cash-control.ts`; shapes and messages in `packages/domain/src/cash-control.ts`, `payment-checks.ts`, `hq-close.ts`.
- **API**: `routes/cash-control.ts`, `cash/control.ts`, `cash/hq-close.ts`. **Relay**: `cash-control.ts`, `hq-closes.ts`. **Till**: `cashier.tsx`. **HQ**: `/shifts`, `/locations/:id/bills`, `/reports/payments`, the order panel.
- **Tables**: `payment_checks`, `hq_shift_closes`; columns `payments.to_check`, `locations.check_payments`. On the Relay: `live_payment_checks`, `hq_closes`.

### 8. Choices made

1. **Show also tells what should be in the drawer.** The manager could already see it in the X report. Whoever counts the drawer should not press Show first; the blind count itself is as it was.
2. **A drawer is old at the moment the trading day changes** (4 am unless the location says otherwise), not after a grace period. A bar that is open past that hour sets its day change later in HQ.
3. **No drawer open does not stop orders.** Only a drawer left open does.
4. **Accepting an online order counts as a new order.** Rejecting it, and the guest's page, are as they were: the storefront is not closed for it.
5. **Moving items to a free table stays allowed** with an old drawer: the bill is not new to the kitchen or the guests.
6. **HQ types one amount**, not the number of each note. The count detail stays empty for such a drawer.
7. **HQ always gives a reason**, also when the drawer is exact. A second person is not asked for: the permission is the approval.
8. **Somebody counted on the till and did not close**: HQ starts from that count. Entering the same amount keeps who counted; another amount is a new count by whoever types it.
9. **At a Relay location HQ asks, and the Relay closes.** The other way, closing it in the cloud and telling the Relay later, could close a drawer that is taking money.
10. **HQ cannot close a drawer whose Relay is offline.** Its figures are old, and the till there can close it.
11. **A manager's own payments need no check.** Neither do refunds, which need a manager already, or a debt paid at the till, which is cash in.
12. **All ways of paying are checked**: cash, card and on account.
13. **Checking is done on the till only.** The cash and the card machine are there.
14. **The list goes back 31 days.** Older ones keep "To check" in HQ and leave the till's list. Turning the setting off marks no new payments; those that wait stay.
15. **A business's own roles** that may hire staff and void items got `payments:confirm`. `shifts:cashier` stays only with those that may run the cash drawer (`shifts:manage`): anybody else would see what a drawer should hold before counting it. Migration 0169 gave it to more roles, 0170 takes it back from them.
