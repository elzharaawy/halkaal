# Phase 10 plan

Progress and results: `docs/phase-10-progress.md`. Part 1 (bill before payment, fast entry, floor totals) needed no plan. This file has the details of part 2.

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
