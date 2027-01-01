# Kitchen screen and terminal in the new design

Designs: `docs/design/15 kitchen and terminal/` (9 pictures, `figma-layers.xml`). Four parts, one commit each, in the cloud and on
the Relay (0.1.11, not released). Prices, tax, payments, journal entries, stock and permissions do not change.

Everything that exists today and is not drawn stays, in the new style. "Choice" marks what was open and what was taken.

## Part 1. Kitchen screen

**The bump.** `kitchen_tickets.bumped_at` (cloud, migration 0175) and `live_tickets.bumped_at` (Relay, 0018), both nullable.
`status = 'done'` and `done_at` keep their meaning: nothing left to make, at the time the last item became ready. Tickets done before
get `bumped_at = done_at`, so they do not come back.

- On the screen: tickets with something to make, and tickets that are done, not bumped, on a bill that is not cancelled, with an item
  that is neither voided nor served (`waitsForBump` in pos-core). Serving, cancelling and voiding write nothing extra: the rule is read.
- Undoing an item makes the ticket "not done" again and clears the bump (`settleTickets`).
- Recall takes the ticket bumped last that still waits for a waiter, and clears `bumped_at` only. Its items stay ready.
- `GET /kds/board`: `tickets` stays what it was (something to make), and lane 3 comes in a new field, `toBump`. A kitchen screen
  from before reads `tickets` only, so it shows neither bumped nor waiting tickets.
- `POST /kds/tickets/:id/steps` (new): start cooking and finish cooking, several items in one tap, each with the state the screen showed.
  `POST /kds/tickets/:id/bump` with `{ "ready": true }` bumps only when everything is ready (409 otherwise). Without it, as an older
  screen sends it, everything left becomes ready and the ticket is bumped, as before.
- Relay events carry `bumpedAt`. One without the field comes from an older Relay: a done ticket is then bumped.
- HQ: Bump sets the bump too. HQ's Kitchen display also shows tickets that wait for the bump, else a ticket recalled there would be nowhere.

Choices:

- The timer of a ticket in lane 3 stands still at the time it took. It was cooked in time or not; waiting for the bump does not change that.
- "8 over target" counts the cards that say OVER TARGET, in all three lanes.
- Counts on the station buttons and "open tickets" are all tickets on the screen, lane 3 included.
- "No tickets bumped yet today" stands while no ticket was finished today; after that the number finished and today's average.
- A finished ticket that nobody bumps leaves by itself after 24 hours (`BUMP_WAIT_HOURS`). Recall reaches back as far.
- Start cooking and Finish cooking do all items or none: when one was voided or asked about meanwhile, the tap is refused with the
  reason and the screen shows the ticket as it is now.
- In lane 3 the button beside an item is its undo, where the picture has an X: "Can't make this" means nothing for food that is made.
- Item rows are 48px apart (the picture: 40), so that a finger hits them. Options and notes are 14px (the picture: 12), as today.

## Part 2. Terminal top bar and floor plan

- **Top bar**: tabs "Floor plan" and "Order taking" on the floor and order screens. Sign-in and the other screens keep their own title in it.
- **Rooms**: tenant table `floor_rooms` (location, area, background, description up to 60), migration 0176 and its RLS 0177. Seven backgrounds:
  `plain`, `bar`, `dining`, `pods`, `private`, `garden`, `terrace`. `PUT /locations/:id/areas/room` (`location:manage`, like the tables). Renaming
  an area keeps its row; an area that is gone loses it. In HQ on `/tables`, in the Relay's copy, and in the floor answer as `rooms`.
- `RoomBackground` in `packages/ui` draws them, in HQ and on the terminal: tokens only, `aria-hidden`, no pointer events.
- **Tables** are drawn by their seats, chairs around them. Where tables lie too close for their drawn size, the plan moves them apart
  on the screen only (`layoutTables`); what HQ saved does not change. Choice: a full room makes the plan taller and it scrolls.
- **State**: Food ready, Bill requested, Over 90 min, Ordered, Seated, in that order. HQ's live floor keeps its own order.
- The old-drawer block, alerts, notices and every button of today stay.

## Part 3. Order screens

- Shared by both: `menu-panel.tsx` (categories, search, quantity, course, cards, options window) and the order lines.
- **A, an open order**: the same screen and rules in the new style. Choice: buttons are drawn 36 or 40px high as in the picture and
  take a finger on 48px.
- **B, a new order** (`new-order.tsx`): a draft per person and location in the tablet's own database, never on the server. It keeps what was
  chosen and the prices that were shown, and is worked out with pos-core, so its totals are the server's.
  Thrown away after 24 hours.
- **Place order** = `POST /orders/place`, one transaction in the cloud and one `Store.write` on the Relay: open, lines, send, discount. The draft makes
  the order's id. The same id with the same lines answers the order that is there; other lines are 409 `ORDER_EXISTS`.
  - 409 `TABLE_OCCUPIED` with the bill there: choose another table, or open that bill. Nothing is added to it.
  - 409 `MENU_CHANGED` names what is sold out and what has another price. The waiter takes it off, or accepts the new price, and places again.
  - Discount: chosen in the draft; above the staff limit a manager's PIN is asked for at "Place order" and never kept. Refused = nothing is placed.
  - Without the Relay the tablet makes the order itself and queues this one request, as for an order from the floor. Refused later: the notice in the
    top bar says why and "Open again" puts it back as a draft. Choice: its discount is a change of its own behind it, with the sealed PIN that
    discounts given offline have today. The food is in the kitchen by then, so a PIN that turns out wrong takes the discount away, never the order.
  - A Relay that is too old says so on the screen (`features` of `GET /venue`); the floor plan still opens orders there.
- Choice: an order with no items cannot be placed. A table that only sits down is still opened from the floor plan.
- Choice: the discount here is on the whole bill, as drawn. One on a single item is given on the open order.

## Part 4. Delivery

- `ORDER_TYPES` gets `delivery` (migration 0178; `orders_type_check` is the one rule that changes). Who it goes to is `orders.delivery`
  (`{ name, phone, address }`); a check allows it on deliveries only.
- Works like a takeaway: no table, the same prices, tax, kitchen, payment and books. Placed in one go from Order taking, with its details
  (`POST /orders/place`; `POST /orders` takes no delivery). A mistake is corrected on the open order (`PATCH /orders/:id { delivery }`), offline too.
- Named where the type is named: kitchen screen, kitchen ticket, receipt, My tables (a group of its own), HQ's lists, filters and search, reprints,
  notices. In "Sales by section" it is a section of its own. It is sold by the venue, so it counts as `venue`, not `online`.
- **Who sees what**: the kitchen (screen, paper, HQ's kitchen pages) the first name only. Lists on the till the name. Phone and address are on the open order
  and on the receipt. HQ says "Delivery" and nothing of the guest. Never in a journal entry or an address of a page.
- **Forgotten after 90 days**, like the guest of an online order: details and notes, by the same hourly job (`delivery_guest_retention_targets`, migration 0179),
  also on Relay events that were set aside, on the Relay itself and in what it never printed. An event that arrives later than that
  brings the sale without the guest. A tablet drops the orders it keeps for offline work 7 days after they were opened.
- The button is off with "The Relay needs an update" when `GET /venue` does not say it can (`features`).

Choices:

- The phone number is kept as typed (7 digits or more), so that one from abroad fits too. The address is one text of up to 200 characters.
- The details stay in the draft when somebody taps another type and comes back; they are only sent with a delivery.
- When a customer is chosen first, their name is filled in. Their number is not: the till only knows its last 4 digits.
- Deleting a customer does not empty the details of their deliveries earlier than after 90 days, as with online orders.
- Delivery starts from Order taking only. The floor plan keeps its Takeaway button.
- Not now: fees, drivers, zones, delivery from the online shop.

## Order of work

Part 1, 2, 3, 4, each with its tests and pictures at 1440 beside the design, then the documents, the whole test run on Node 24, and local
Tably restarted with its data. Nothing is pushed or released.
