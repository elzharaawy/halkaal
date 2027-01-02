# Relay plan (offline mode)

Status: **approved** (2026-12-19). Decisions are in §11; §12 must be done before any real venue pilot.

Designs: `03 launch screens/screens/relay-console-overview.png` (`Relay.dc.html`) and
`hq-relay-pairing.png` (`Pairing.dc.html`). Today the docs call this "phase 2"; the work below is the
Relay phase whatever its number.

## 1. Goal

A venue keeps trading when the internet goes down: tables, orders, kitchen tickets, payments (cash and
card), refunds, voids, shifts and Z reports all keep working on the local network. When the connection
returns, everything reaches the cloud in order, exactly once, and the ledger ends up as if the venue had
never been offline.

Kitchen tickets and receipts print from the Relay to network printers on the LAN, also offline (§10, "Printing").

Not goals for this phase: tablets working when the **Relay itself** is down, storefront orders, several Relays per
location.

## 2. The main decision: the Relay owns the location's live data

When a location has a paired Relay, the Relay is the **only writer** of that location's live data, online or
offline. It is not a cache that takes over during outages.

```
tablets / KDS ──LAN──► Relay (SQLite)                         Cloud (Postgres)
                       • live data: orders, payments,  ──events──►  applies events, posts the ledger,
                         shifts, tickets, counters                  reports, HQ
                       • copy of HQ data (read-only)   ◄─changes──  menu, staff, PINs, tables, devices
```

Why: with one writer per location, the hard case (the same order changed in two places) cannot happen,
online or offline. The behaviour is also the same with and without internet, so the offline path is the
everyday path and gets tested every day, not only during outages.

Two kinds of data, two directions:

| Data                                                                                                              | Writer     | Relay holds                 | Direction               |
| ----------------------------------------------------------------------------------------------------------------- | ---------- | --------------------------- | ----------------------- |
| **Live**: orders, lines, kitchen tickets, payments, refunds, shifts, cash movements, counters, 86'd items         | Relay      | the real data               | Relay → cloud (events)  |
| **HQ data**: menu (resolved POS menu), tax rates, course names, staff + PIN hashes + permissions, tables, devices | Cloud (HQ) | a read-only copy, versioned | cloud → Relay (changes) |

Locations **without** a Relay keep working as today (tablets call the cloud API directly). Both modes exist
side by side.

## 3. Pairing (design `hq-relay-pairing.png`)

1. **Choose location** and **Install the Relay** (HQ steps 1–2: pick the location, download/run the Relay).
2. The unpaired Relay makes an ed25519 key pair and shows a **6-character code** (no 0/O/1/I) on its console
   and in its log. The code is valid for 10 minutes.
3. **Enter pairing code** in HQ (`/devices/relay`). The Relay polls the cloud with its code and public key.
   When an admin with `devices:manage` enters the code, the cloud creates a `devices` row of kind `relay`
   for that location, stores the public key and returns a long-lived Relay credential. The Relay then
   downloads its first full copy of HQ data. One active Relay per location: pairing a new one revokes the old
   one after its queue has been sent (or by force, with a warning that unsent events stay on the old box).
4. **Add tablets**: the Relay console shows a QR code (Relay LAN address + one-time code). A tablet scans it,
   gets a name and a role (POS or Kitchen; Bar comes later), and receives a device token **from the Relay**. This
   works offline. The Relay sends a `device.paired` event. Tablets paired today against the cloud keep their
   tokens: their hashes come down with the HQ data.
5. **Network check** panel: Relay on the LAN (its IP), internet to the cloud (latency), static IP advice
   (DHCP detected). "Printer discovery" stays as "Later": printers are added by address on the console's Printing page.

Relay → cloud requests are signed with the Relay key (request signature header plus the credential), so a
copied token alone is not enough.

## 4. Tablets talk to the Relay

- The Relay serves the terminal and KDS builds (as it already does) **and** the same `/api/v1` routes the
  terminal and KDS use today: `auth/pin-login`, `terminal/staff`, `locations/:id/menu|tables|orders|shift`,
  `orders/**` (lines, send, void, payments, refunds, receipt), `shifts/**`, `kds/**`. The terminal keeps its
  code and only changes its base URL. Paths, bodies, errors (`VERSION_CONFLICT`, `NO_OPEN_SHIFT`, ...) stay the same.
- **Staff sign-in offline**: PIN hashes and permissions come down with the HQ data. The Relay checks PINs,
  counts failures (5 → 15 min lock, as in the cloud) and issues 15-minute staff tokens signed with its own key.
  Manager approval (`approval: { membershipId, pin }`) is checked on the Relay the same way.
- **KDS**: still polls `GET /kds/board` (now on the Relay, so it is fast and works offline). Server-sent events
  come later.
- **LAN transport**: HTTPS from the Relay at its own hostname
  (`https://192-168-1-20.r<device id>.<domain>:4100/terminal/`, §12); plain HTTP in development only. The tablets
  load the app from the Relay, so they need no service worker to start offline.
- If the **Relay** cannot be reached, a signed-in terminal keeps taking orders on its own (§10, "Terminal offline
  queue"): changes are applied locally with the pos-core rules, kept in the Dexie outbox under their command ids and
  sent when the Relay answers. Money (payments, refunds, voids, the drawer, closed bills, receipts) waits for the
  Relay. There is no fallback to the cloud in this phase (§11).
- **A device revoked in HQ stops here too.** HQ's copy names every tablet and kitchen screen that was revoked, anywhere in the organisation
  (`revokedTokenHashes`; the hash of a token, never the token), and the Relay looks there before anything else: 401 `DEVICE_REVOKED`, also for one it paired
  itself (its own `tablets` row stays, for the names in the sync log). It counts from the Relay's next contact with the cloud (within 15 s), after a restart and
  without internet too, and for devices revoked before this was built. Every other device, and the Relay, go on.
  - **Nothing saved is lost**: bills, payments, kitchen tickets and the drawer are the Relay's, not the tablet's; another tablet goes on with them.
  - **The device** signs out, says "This tablet was revoked in HQ" and shows its pairing screen, also after a reload. A new code pairs it again; the old token
    stays refused. A cloud or a Relay that does not say why (`DEVICE_UNAUTHORIZED`) makes it say "is not paired any more".
  - **What a tablet had not sent is never sent by itself** (`setAside`, `apps/terminal/src/offline.ts`), also not after it is paired again: the sign-ins it was made
    under are bound to the old pairing, so it would count for whoever signs in next, and by then somebody has most likely entered it on another tablet. Each
    change is listed on that tablet as not saved until somebody has read it. An order still being taken is a draft: it stays on the tablet for its 24 hours and
    goes out only when a waiter sends it.
  - **HQ says when it stops** (`GET /devices`, `stops`): at once without a Relay, within a minute, when the Relay is back online, or when the Relay has its update.
    It says that a device has stopped only once the Relay has named the copy it holds (`devices.relay_told_at`), so a lost answer never looks like a stop. What a
    device does before that is real work and is taken like any other.
  - **Older versions**: a Relay asks for the list (`revoked=1`, from 0.1.11). One that does not gets exactly the copy it always got and keeps letting in the tablets
    it paired itself; HQ says that it needs an update. With an older cloud there is no list and nobody is refused for it.

## 5. One copy of the business rules: `packages/pos-core`

Pricing, modifier checks, tax, payments, refunds and shift maths used to live in the API route handlers on
Postgres. The Relay needs the same rules on SQLite.

- **`@tably/pos-core`** (slice 1, built) is pure and has no I/O. It holds `findMenuItem` / `priceLine` (price
  from the menu, modifier min/max), `buildOrder` (stored records → the `Order` the clients see: line tax,
  totals, paid, balance, refunds), `checkPayment`, `planRefund` (the last of a line gives back exactly what is
  left), `drawerTotals` and `countOutcome`. Rules throw `PosError(status, code, message)`, so the API and the
  Relay answer with the same status and code. Tests cover it with Vitest and fast-check.
- The API calls these and keeps its own Postgres reads and writes. The Relay calls the same functions with
  SQLite reads and writes.
- **Changed from the first draft**: the API is _not_ rewritten as `decide(state, command) → events` in slice 1.
  Rules move into pos-core as the Relay needs them (send, void and kitchen rules come in slice 4). The event
  types (§6) are defined in pos-core in slice 4, where the Relay first writes them.
- The ledger is **not** in pos-core: only the cloud posts journal entries (§7).

## 6. Events and the outbox

Every change on the Relay is one SQLite transaction that writes both the new state and one or more
**events** into `outbox`, so a change is never saved without its event.

- Event names follow the console design: `order.opened`, `order.items_added`, `order.items_removed`,
  `order.sent`, `order.line_voided`, `order.cancelled`, `payment.captured`, `refund.issued`, `shift.opened`,
  `cash.moved`, `shift.counted`, `shift.closed`, `ticket.bumped`, `ticket.recalled`, `item.availability_set`,
  `device.paired`, `pin.locked`.
- An event is a **fact with everything needed to replay it**: ids, snapshots of names, prices, tax rates
  and modifiers, amounts, who did it, who approved it, the reason, `occurredAt`, and the order `version`
  it produced. The cloud never prices lines again: if a price changed in HQ while the venue was offline, the
  bill still says what the guest was charged.
- **Ids**: tablets make the UUIDv7 ids of new things (order, line, payment) and a `commandId` per request. The
  Relay ignores a `commandId` it has already handled and returns the first result, so retries from the
  terminal outbox are safe.
- **Order**: the Relay numbers its events `seq` 1, 2, 3, ... with no gaps. Columns added to `outbox`: `seq`,
  `type`, `aggregate_id`, `occurred_at`, `size_bytes`.
- **Sending** (`SyncWorker`, which already has backoff): batches of up to 200 events or 512 KB, oldest first, to
  `POST /api/v1/relay/events`. The cloud applies them in `seq` order inside transactions, stores the last
  applied `seq` per Relay (`relay_streams`) and answers with it. The Relay marks everything up to that number
  sent. Delivery is at least once, applying is idempotent (a `seq` at or below the stored one is skipped), so
  each event takes effect once. Sent events are kept 30 days for support, then deleted.
- **Down-sync** (built in slice 3, simpler than first planned): `GET /api/v1/relay/snapshot?since=<version>`
  (signed) returns the location's whole HQ copy (location, business, POS menu, revenue account per item, tables,
  staff who can sign in here with PIN hashes and permissions, tablet and kitchen-screen token hashes). The
  version is the SHA-256 of the snapshot, so `since` = the current version answers `{ changed: false }` and
  nothing is sent. It replaces the per-row change feed: one location's HQ data is small, a whole copy can never
  drift, and a removed staff member simply disappears from the next copy (a revoked tablet is named in it, §4). The Relay stores it
  in `hq_snapshot` (kept across restarts, so it starts offline with the last copy) and pulls it every 15 s
  (`RELAY_SYNC_INTERVAL_MS`); that signed pull is also its cloud check. A push hint can come later.
- **Console** (`relay-console-overview.png`): Cloud connection (Online / Offline since, retry interval),
  Queued changes (count, oldest, size), Connected tablets (+ kitchen screens), Sync queue table (event, source
  device, size, status), On this network (devices, signed-in staff, last seen), **Retry sync now**. Printers
  tile and rows and Test print came with printing (§10). HQ gets the sidebar Relay card and the "All locations
  synced" pill from the same status.

## 7. Order numbers, payments and the ledger offline

- **Order numbers**: the Relay owns the location's `order_counters` (per trading day, `dayRolloverHour`),
  so numbers keep counting up with no gaps or repeats offline. The cloud stores the number from the event and
  never makes its own numbers for a location that has a Relay. Orders made in the cloud later (storefront)
  are sent to the Relay to be numbered, or, when it cannot be reached, get their own series (`W-12`), so the
  two can never clash. The unique index (location, trading day, number) stays.
- **Payments**: cash works offline as today (drawer on the Relay, `NO_OPEN_SHIFT` / `DRAWER_COUNTED` rules
  apply). **Card** payments are taken on the separate card machine, which works on its own; the POS only
  records amount, tip and the approval code, so recording them offline is safe. Splits, tips, refunds and voids
  work the same way. Blind count, approvals, close and Z report run on the Relay.
- **Ledger**: only the cloud posts, when the event arrives: `payment.captured` that pays the bill posts
  `saleEntry`, `refund.issued` posts `refundEntry`, `cash.moved` posts `cashMovementEntry`, `shift.closed` posts
  `cashOverShortEntry`. The **entry date is the trading day of `occurredAt`**, not the day it synced, so a
  Saturday outage synced on Monday still lands on Saturday. Entries still balance and still cannot be changed.
  The source id (order / refund / movement / shift) plus the unique index on source stops double posting.

## 8. Conflict rules

1. **Live data**: one writer (the Relay), so tablets are the only source of conflicts, handled as today:
   `orders.version` and 409 `VERSION_CONFLICT`. Two tablets changing the same order offline is the same case as
   online.
2. **The cloud refuses direct live-data writes** for a location with an active Relay (409 `RELAY_OWNED`) and
   tells the client to use the Relay. HQ reads keep working (they may be behind while the venue is offline;
   HQ shows "last synced 12:07").
3. **HQ data changed while offline** (price, item archived, new staff member): the Relay gets it on reconnect.
   Orders already taken keep their snapshots. A new item can't be sold until the change arrives.
4. **Staff removed or PIN changed in HQ while offline**: the Relay doesn't know yet, so the old PIN still works
   until the next down-sync. The cloud still accepts that person's events, because the sale happened, and marks
   them in the audit log. Revocations are pushed first, as soon as the Relay is back online.
5. **Relay revoked or replaced** while it holds unsent events: the cloud refuses new commands from it but still
   accepts its queued events up to the revocation time, so money records are never thrown away. A forced
   replacement shows how many events stayed on the old box.
6. **An event the cloud can't apply** (an invariant fails, a bug): it goes to `sync_quarantine` with the
   reason, the cloud acknowledges it so the queue keeps moving, and later events for the **same aggregate**
   (that order or shift) are quarantined too. HQ and the Relay console show an alert. Quarantined events are
   fixed and replayed, never deleted.
7. **Clocks**: `occurredAt` comes from the Relay clock. The cloud also records `receivedAt` and the clock
   offset it measures on each sync. The console warns when the offset is over 2 minutes, and the trading day
   always uses the location's time zone.
8. **Duplicates**: a repeated `commandId` (terminal → Relay) or `seq` (Relay → cloud) is a no-op that returns
   the first result.
9. **A PC that is paired again** (it was replaced, and the venue went on without it) changes nothing it kept until that was
   compared with Tably. What is live on a Relay is what Tably has; what only the PC has stands beside it, and shuts the bill.
   - Before it can be paired again it has sent its queue (rule 5), so Tably has each of its records: booked, or waiting in HQ.
   - With the first answer of the new pairing everything it kept is set aside (`live_holds` in SQLite, `holds.ts`): bills with
     their tickets and payments, drawers, people clocked in. Tably's open bills, its drawer and its bills still in the kitchen
     come with that answer and are live at once. The rest is asked for after it (`POST /relay/compare`, signed, 50 at a time,
     the newest first, `compare.ts`) and after each upload until nothing is left.
   - **Not compared yet** (`BILL_NOT_COMPARED`): the bill can be looked at; no change, payment, refund or print. Without internet it stays
     so, also after a restart. New orders, and the bills Tably has sent, work. The report of a closed drawer waits for its bills.
   - **They agree**: Tably's version is the live one: paid, closed, moved, cancelled. Nothing of the PC's copy is left.
   - **They do not** (`BILL_CONFLICT`): a payment, refund or cash movement Tably has not booked, or a change of another Relay that waits
     in HQ. Tably's version is shown, the PC's own is kept beside it, and nobody can pay or change the bill. The till lists such bills
     with what each side has. A drawer is not shut: Tably's goes on, with a note that cash is missing from it.
   - **A manager ends it in HQ** (Devices > Relay sync, `devices:manage`): "Retry" books what was set aside, where it can be; "Keep Tably's
     version" (`POST /sync-quarantine/:id/keep`, a reason) closes it without booking anything, on record with who and why. It is offered only for
     a replaced Relay or a bill that went on elsewhere. A bill Tably never took stays on the PC, shut (`BILL_SETTLED`).
   - A bill only the replaced PC knew keeps its own id; when its number is taken by then, it gets a free one (the number + 1,000).
   - **The cloud writes no older bill over a newer one**: `orders.relay_device_id` is the Relay that wrote it last, and an event of another one
     that does not build on that version is set aside (`CHANGED_ELSEWHERE`). Of kitchen taps the newest counts.
   - **The Relay that is running** hears of it: the answer to a batch has `othersMark`, which changes when another Relay sent something late or HQ
     settled something; then it asks what (`GET /relay/news`) and compares those bills. The kitchen goes on cooking from a bill that is shut.
   - A change a tablet had queued for such a bill waits on the tablet and is sent again.
   - A Relay that was not paired again never gets here, and works as before, also without internet.

## 9. Relay SQLite schema (`packages/db/src/sqlite`)

- Already there: `outbox`, `relay_meta`. `outbox` gains the columns in §6.
- **HQ copy**: `hq_snapshot` (one row: version, the snapshot JSON of §6, received at). PIN lockout counters
  live with the live data (slice 4), since they change on the Relay.
- **Live data** (the same columns as Postgres where they apply, money as integer cents): `orders`, `order_lines`,
  `kitchen_tickets`, `order_counters`, `payments`, `refund_lines`, `shifts`, `cash_movements`, `commands` (handled
  command ids → result). `live_holds`: what a PC kept from before it was paired again (§8.9).
- Rows keep `org_id` / `business_id` / `location_id` so events map onto cloud rows without guessing. There is no
  RLS in SQLite: the Relay holds a single location.

## 10. Slices (each its own commit, all checks green)

1. **pos-core** (done): pricing, order totals, payment, refund and drawer rules in `@tably/pos-core`; the API
   uses them, with the same behaviour and tests.
2. **Pairing** (done): `devices.kind = 'relay'`, pairing codes, Relay key and credential, signed requests, Relay
   console (`apps/relay-console`) pairing screen, HQ `/devices/relay` (design), Relay rows on `/devices`.
3. **Down-sync** (done): signed `GET /relay/snapshot?since=` (whole copy, content-hash version), `hq_snapshot` on
   the Relay, "HQ data" on the Relay console.
4. **The Relay serves the terminal API** (done) for orders, kitchen and staff sign-in on SQLite through pos-core, with
   events written to the outbox. The terminal and KDS point at the Relay; tablet pairing by QR. As built:
   - Routes (`apps/relay/src/pos-routes.ts`, `kitchen-routes.ts`): `venue`, `terminal/device|staff`, `auth/pin-login`,
     `locations/:id/menu|floor|shift|orders`, `orders` (open, get, patch, lines add/edit/remove, send, cancel, void
     with approval) and `kds/**`, with the cloud's paths, bodies, answers and error codes. Payments, refunds,
     receipts and shifts answer 501 `NOT_ON_RELAY_YET` until slice 6 (`GET /locations/:id/shift` is `{ shift: null }`).
   - The order rules the routes need moved into pos-core (`checkNewOrder`, `checkChange`, `checkEditable`,
     `removalOf`, `checkVoidable`, `ticketsToSend`, `checkCancel`, `checkNotBelowPaid`); the API uses them too.
   - **Live data storage differs from §9's first draft**: an order with its lines is one JSON record
     (`live_orders.data`, the pos-core `OrderState`) with the columns it is looked up by (status, table, trading
     day, number; one open order per table and unique numbers are indexes). Tickets, counters, PIN attempts, local
     86s, Relay-paired tablets and their codes are plain tables. One SQLite connection, so requests take turns
     (`Store`); a change and its events are one transaction.
   - **Events** (types in pos-core `events.ts`) carry the resulting order state, not a delta, so the cloud can apply
     them without the earlier ones' details; outbox rows get `seq` (gap-free), `aggregate_id`, `occurred_at` and
     `device_id`.
   - Staff sign-in checks the argon2id PIN hashes from the snapshot (`hash-wasm`, no native module), counts failures
     on the Relay (5 → 15 min, `pin.locked` event) and issues 15-minute staff tokens (HS256 with a secret kept in
     `relay_meta`, the cloud's claim shape). Manager approval works the same way.
   - 86: a kitchen screen's 86 on the Relay wins over HQ's for that item (`item_availability`); the snapshot keeps
     86'd items (`unavailableItemIds`) so they can be brought back offline.
   - Tablets: the console's Terminals page makes a one-time 6-digit code (10 min) shown as a QR code of
     `http://<relay>:4100/terminal/?pair=<code>` (or `/kds/`); the app pairs itself from the link, or the code is typed
     on the usual pairing screen. Making codes and listing tablets answer only on the venue PC (loopback).
   - The terminal and KDS find out at start-up whether they are on a Relay (`GET /api/v1/venue`; the cloud answers 404) and remember it. On a Relay, a request that cannot reach it, or the 5 s heartbeat failing, shows a
     blocking "Relay offline" screen and a red status pill until it answers again (decision 2).
5. **Up-sync** (done): `POST /relay/events`, `relay_streams`, cloud apply with ledger posting by `occurredAt`,
   quarantine, `RELAY_OWNED`. Relay console overview; HQ Relay card and synced pill. As built:
   - Batches of 200 events / 512 KB, oldest first; the cloud skips seqs at or below `last_seq`, answers the new one,
     and 409 `SEQ_GAP` names where to resume. An empty batch is the heartbeat and carries the queue for HQ.
   - Money and drawer events post through `ledger/postings.ts` (shared with the routes), dated by the trading day of
     `occurredAt`; the journal source index backs up the seq check.
   - Quarantine (§8.6) applies each event in a savepoint; HQ lists and replays at `/devices/sync`.
   - Order numbers: every snapshot answer carries the cloud's order counters, and the Relay numbers on from them
     (found in the visual check: a Relay paired mid-day reused #1).
   - The Relay build starts `dist/main.js` and waits for `/health` (`scripts/check-dist.mjs`).
6. **Money offline** (done): payments, splits, tips, refunds, voids with approval, shifts, blind count, Z report on the
   Relay. As built:
   - `drawer-routes.ts` (open, cash in/out, count, close, X/Z) and the payment, receipt and refund routes in
     `pos-routes.ts`, on `live_shifts`, `live_cash_movements` and `live_payments` (JSON records, as for orders). Each
     change emits `shift.opened|counted|closed`, `cash.moved`, `payment.captured` or `refund.issued`.
   - The rules both sides need moved into pos-core: `shiftView` (blind count), `shiftReport` (X/Z) and `receiptOf`;
     the API uses them too.
   - Pairing a Relay is refused (409 `SHIFT_OPEN`) while the cloud has an open drawer at the location: once paired,
     the cloud could never close it, and the Relay's own drawer would clash with it.
   - `apps/api/test/relay-sync.test.ts` trades a whole day offline (split bill with tips, a void, a refund, a paid out,
     a short count) and checks the cloud ends up with the same bills, the same Z report and balanced books.
7. **Failure drills** (integration tests): an hour offline with sales, refunds and a shift close, then reconnect
   and check the cloud data and trial balance match; Relay restart mid-batch; duplicate delivery; clock skew;
   a quarantined event; HQ price change during the outage.

### Still open before the Relay phase is done (checked 2026-12-20)

- ~~Slice 7, failure drills~~ (done): duplicate delivery, a dropped line mid-sync, quarantine and a whole offline day
  came with slices 5 and 6; `relay-sync.test.ts` > "failure drills" adds a Relay restart mid-batch (the cloud applied
  the batch, the box died before the answer, it starts again from its SQLite file and resends: same bills, each sale
  posted once), clock skew (3 minutes fast still syncs and is measured on both sides; 6 minutes is refused, runs
  offline and keeps its queue; fixed, it all goes up) and an HQ price change during an outage (lines keep the price
  charged, the next line after the reconnect has the new price, the sale posts what was charged).
- ~~Terminal → Relay retries~~ (done): every terminal and kitchen-screen change sends `x-command-id` (a UUID). The
  Relay records it in SQLite `commands` in the same transaction as the change (`Store.write`) and answers a repeat
  with the first status and body (`x-command-replayed: true`); a refused change is not recorded, so it can go again.
  The same id on another path is 409 `COMMAND_REUSED`; applied but its answer never saved (a crash in between) is 409
  `COMMAND_PENDING`. The terminal sends a change once more after a network error, on a Relay only (the cloud keeps
  no ids). Rows are kept 7 days. Commands made while the Relay
  is unreachable go to the terminal's Dexie outbox (next item).
- ~~Terminal offline queue~~ (done, `apps/terminal/src/offline.ts`, `local-order.ts`): when the Relay cannot be reached
  (a request fails twice, or the 5 s heartbeat says so) a signed-in tablet keeps taking **orders**: open a table or
  takeaway, add / change / remove new items, covers, notes, send to kitchen, cancel. Each is priced and checked on
  the tablet with the same pos-core rules (`openLocal`, `addLineLocal` ... from the menu and floor it saved on
  every successful read), shown at once, and written to the Dexie `outbox` (kind `change`) with the request and
  its **command id as the item id**. The tablet makes the ids of the order and of each line (`id` on
  `POST /orders`, `lineId` on `POST /orders/:id/lines`; the Relay keeps them and refuses a taken id with 409
  `ORDER_EXISTS` / `LINE_EXISTS`), so later queued changes can name them. Queued requests carry no `version`
  (the Relay accepts that; an order moved on by another tablet is not a conflict for "add a line"). While an order has
  changes waiting, its screen and the floor show the tablet's copy, and new changes to it queue behind them.
  **Replay** (`flush`, every 3 s while the Relay answers, on reconnect and on sign-in): oldest first, each with its
  own `x-command-id`, so a change that got through before the answer was lost is answered from the Relay's memory
  (`x-command-replayed`) and applies once (`offline.test.ts`: lost answer; `pos.test.ts`: ids and repeats). A network
  error or 503 stops the run and keeps the rest; 401 tries the token it was made under, then the signed-in one, then
  waits for a sign-in. A refusal (table taken, item sent elsewhere, ...) is marked failed with the Relay's message,
  the later changes to that order are marked failed too (they depended on it), and the top bar lists them until
  they are dismissed; the order is then shown as the Relay has it. **Not offline** (they need the Relay): payments,
  split, refunds, voiding a sent item, Cash drawer, Closed bills, printing, KDS. A tablet **reloaded** while the
  Relay is down keeps its queue but cannot sign in (PINs are checked by the Relay): it shows "Relay offline" and
  sends when it is back and someone signs in. **Time**: a queued change goes with
  `x-occurred-at` (the tablet's clock when it was made) and `x-tablet-time` (the tablet's clock when sent).
  `eventTime()` (`apps/relay/src/event-time.ts`) takes the tablet's clock error (Relay now − tablet now) off the time of
  the change, never later than now and never more than 7 days back, and that is the event time: the order's `openedAt`
  and trading day, a line's `createdAt`, the kitchen ticket's `sentAt` (the KDS timer counts from when it was sent,
  not from when the Relay heard), `closedAt`, and the event's `occurredAt`. The event also carries `receivedAt`,
  the Relay's own receive time. Changes made while the Relay was reachable carry no headers and happen now. Limits:
  orders made offline get their number on arrival, and the kitchen sees them then (printers print then).
- ~~Replacing a Relay~~ (done, §3, §8.5): a revoked or replaced Relay may still `POST /relay/events` (only that:
  the snapshot and everything else answer 401). Events made up to its revocation are applied; later ones go to
  quarantine as `AFTER_REVOCATION` ("After replacement" in Sync issues) for an admin to check and replay. On its next
  cloud check the old Relay sends its whole queue first, then empties its outbox (a new pairing starts at seq 1) and
  shows a new code. HQ shows, before and after a forced replace (`GET /locations/:id/relay`, the claim's
  `replaced`), how many changes it said were queued at its last sync and the open drawer the cloud knows of.
- ~~Drawer takeover~~ (done): the cloud's first HQ data answer to a newly paired Relay (no `since`) carries a
  `takeover` (`apps/api/src/relay/takeover.ts`): the drawer still open at the location with its cash movements, and
  the orders paid, closed or refunded since it opened, with tickets, payments and refund lines. The Relay stores them
  as they are (`apps/relay/src/takeover.ts`, one transaction, no events) before keeping the copy, so a failure asks
  again. The drawer is then counted, closed and reported on the Relay; its `shift.counted` / `shift.closed` close the
  cloud's row. Pairing no longer refuses with `SHIFT_OPEN`. After a replacement the new Relay gets the old one's
  drawer as of its last sync; cash the old one uploads later lands in the cloud's copy only (the count shows it).
- ~~Clock offset warning~~ (done, §8.7): the Relay measures cloud minus its own clock on every batch (from the ack's
  `receivedAt`) or from the `cloudTime` in a `RELAY_CLOCK_SKEW` refusal; `/relay/status` carries `clockOffsetMs` and the
  console warns past `RELAY_CLOCK_WARN_MS` (2 minutes). The cloud still records its own measurement per stream.
- ~~Removed staff~~ (done, §8.4): HQ records `memberships.deactivated_at`; while applying a Relay event the cloud
  checks its `by.membershipId`, and if that person was deactivated before the event happened it still applies the
  event and writes an `audit_log` row (`relay.removed_staff`, insert-only tenant table, one per event). HQ lists them
  under "Flagged: removed staff and old PINs" on Relay sync (`GET /audit-log`).
  Approvers too: events carry `approvedBy: { membershipId, name, hqAt }` (void, refund, paid out, recount, close
  outside tolerance), and a manager removed before approving is flagged with `role: 'approved'`. **PIN changes**: a new
  PIN set in HQ records `memberships.pin_changed_at`; each event's `by.hqAt` / `approvedBy.hqAt` says when the Relay
  downloaded the HQ copy that checked that PIN (Relay clock, kept in the staff token). Changed before the event but
  after that copy, the cloud writes `relay.old_pin`.
- ~~Open cloud orders at pairing~~ (done): the same takeover carries every order still open at the location
  (lines, kitchen tickets, part payments). The Relay finishes and takes payment for them like its own; the cloud's
  rows are overwritten by the order events as usual and the sale is posted once. An order whose table or number the
  Relay already uses is left in the cloud and logged (`skipped`).
- ~~Paid bills whose food is not finished~~ (done 2027-01-01): a guest may pay before the food is ready. The takeover
  carries these bills too (`paidInKitchen` in `apps/api/src/kitchen/board.ts`): with a ticket to make, one that waits for
  the bump, or food the waiter still has to serve, by the same rules as the screens. Before, such a ticket stayed in HQ and
  was on no kitchen screen. Nothing is posted, and the bill is in no drawer or report of the new Relay. At most the newest
  500 tickets to make, for venues that only print and never finish one. Any Relay version takes them. The takeover
  also carries the online orders among its bills (`onlineOrders`, needs Relay 0.1.11): the kitchen sees the guest's first name
  and the pickup time, the till can close one as not collected, and the Relay clears the guest's details after 90 days.
- ~~A PC that was replaced and is paired again keeps its old bills~~ (done 2027-01-02, §8.9): in a trial the till took a second card payment
  for a bill another Relay had finished; the cloud set that event aside, so nothing was posted twice, but the guest had paid twice. Needs the new
  database, then the new API and HQ, then Relay 0.1.11 (not released): with an older cloud the old bills stay shut, which is safe. A PC that was paired again
  with an older Relay version took its old bills up as live ones before the update; they are not looked through again. No venue runs one; such a PC is
  paired once more, or started with an empty data folder.
- ~~Revoked tablets~~ (done 2027-01-02, §4): a tablet or kitchen screen paired on the Relay kept working there after HQ revoked it. It was gone from the next
  copy of HQ, but the Relay also accepts its own `tablets` row, which nothing removed. Needs the new database, then the new API and HQ, then Relay 0.1.11 (not
  released).
- ~~Auto-start~~ (done): the Relay runs as the Windows service `TablyRelay` (`apps/relay/service/`: a small C#
  wrapper compiled at install time by the `csc.exe` that ships with Windows, so nothing is downloaded). It starts on
  boot, runs as the virtual account `NT SERVICE\TablyRelay` with its data in `C:\ProgramData\Tably\Relay` (only the
  service, SYSTEM and administrators can read it), logs to `logs\relay.log` (10 MB, one old file) and is restarted by
  Windows 5 s, 15 s, then 60 s after a failure. The Relay build became self-contained for it.
- ~~Installer~~ (done): `TablyRelaySetup-<version>.exe` (`pnpm --filter @tably/relay installer`, Windows) installs or
  upgrades everything above from one file: it carries Node, the Relay, the apps, the service wrapper (compiled when
  the setup is built, so it can be signed) and `uninstall.exe`, asks for administrator rights itself, and adds the
  firewall rule (Private networks, the bundled `node.exe` only) and an Apps & features entry. Uninstall removes the
  service, rule, program files and entry, and keeps the data folder unless asked (refused while the outbox has
  changes, unless `/force`). Quiet: `/quiet /api-url <url> /log <file>`. Not an `.msi`: no WiX on the build machine and
  nothing to download; every `.exe` carries a version resource and is signed when `RELAY_SIGNTOOL_ARGS` is set (an
  EV / cloud-HSM certificate is still to buy, so SmartScreen will warn until then).
- ~~Automatic updates~~ (done): releases are signed offline with an ed25519 **release key** (`pnpm --filter
@tably/relay release`: a gzip bundle of `relay/` + `apps/` and a manifest with version, size, SHA-256 and the
  signature over `relayUpdateSignedText(version, sha256)`); a build made with `RELAY_RELEASE_KEY` carries the public
  half as `relay/update-key.pem`. The cloud only passes releases on (`RELAY_UPDATES_DIR`, signed `GET /relay/update`
  and `GET /relay/updates/:version/bundle`): it cannot make one, so a breach of the cloud cannot push code to venues.
  The Relay (`updates.ts`, under the service wrapper only) checks every 6 h, downloads, checks size, hash and
  signature, unpacks to `<data>\updates\versions\<v>`, and installs only when **no drawer is open and the outbox is
  empty**: holding the Store it backs the database up (`VACUUM INTO`), writes the update state (`trial`) and closes
  the Store (503 `RELAY_UPDATING`), then exits 75. The wrapper starts the new version, which must pass its health
  check (its own `/health` over the network, with SQLite) and write `state=ok` within 120 s; if it exits or stays
  silent the wrapper stops it, puts the backup back, marks the version failed (never taken again) and starts the
  previous one. Updates replace the Relay and its apps, not Node or the wrapper (those come with the setup, which
  clears downloaded versions).
- ~~Rollout and HQ view~~ (done): every batch carries the Relay's `software` (version, updates on, staged, waiting
  for drawer/outbox, last check, error, versions rolled back), kept on `relay_streams`. Per organisation
  (`relay_rollouts`) a release goes to **pilot** locations (`locations.relay_pilot`) as soon as it is published and to
  everyone else only once HQ releases it to everyone (`everyone_version`, the newest allowed); **paused** stops every
  offer (a version already downloaded still waits). The cloud applies it in `GET /relay/update` (`rolloutOffer`,
  `@tably/domain`). HQ **Devices > Relay updates** (`GET/PATCH /relay-rollout`, `PUT /locations/:id/relay-pilot`,
  `devices:manage`; changing it needs org-wide access) lists each location's Relay, version and update state
  (`relayUpdateState`).
- ~~Printing~~ (done): kitchen tickets and receipts go from the Relay to network ESC/POS printers (raw TCP, port 9100) on the LAN, so they print without internet. Printers are set up on the Relay console (Printing page)
  or in HQ (Devices › Printers), which asks the Relay (`printer_commands` in the answer to a batch, results in later ones) (the form:
  name, address, port, 80 / 58 mm paper, receipts, which kitchen stations; SQLite `printers`; the cloud holds only what the Relay last reported).
  Sending to the kitchen queues one ticket per station and printer in SQLite `print_jobs` **in the same transaction
  as the send**, so a crash cannot lose one or print one twice; the terminal's Print button on a Relay queues the bill
  for the receipt printers (`POST /orders/:id/receipt/print`, a command, so a retried tap prints once; 409
  `NO_RECEIPT_PRINTER` and the terminal falls back to the browser's print). `PrintService` (`printing.ts`) sends the
  jobs per printer in order, retries after 2 s, 5 s, 10 s, 30 s while a printer is off, and after 15 minutes marks
  them failed ("Print again" on the console; a cold ticket an hour late would mislead the kitchen). It asks each
  printer for its paper sensor every 30 s (DLE EOT 4): Ready, Paper low, Out of paper, Not answering. Console:
  Test print (every printer) on the Overview, a Printers tile and rows as in the design, and the Printing page.
  Layouts (`print-layouts.ts`, plain ASCII so any code page prints them) mirror the KDS ticket and the terminal
  receipt. The logo prints as a raster (`GS v 0`). Not yet: printer discovery, cash drawer kick, routing receipts per terminal, printing
  X / Z reports.
- §12 before any pilot (HTTPS trust and offline DNS are what is left there, plus the venue PC setup in
  `docs/venue-pc-setup.md`).

## 11. Decisions

1. **Single writer**: yes. A location with an active Relay refuses live-data writes sent straight to the cloud
   (409 `RELAY_OWNED`).
2. **Relay down**: tablets stop taking changes and show a clear "Relay offline" state. A cloud fallback
   (with a lease, so there is never more than one writer) comes later.
3. **Plain HTTP on the venue network** is fine for development only; see §12.
4. **Naming**: this stays phase 2.
5. The manager X-report exception to the blind count stays (`shifts:manage` may run an X report before the count).

## 12. Required before any real venue pilot

- ~~**HTTPS on the venue network**~~ (done, with two things left below): the Relay makes an ECDSA P-256 TLS key
  (SQLite `relay_meta`, never sent anywhere) and, once paired, asks the cloud with a signed
  `POST /relay/certificate` for a certificate for `*.r<device id>.<RELAY_DOMAIN>`, sending only the public key. It
  serves the terminal, the KDS and its API over TLS on its LAN port at `<a-b-c-d>.r<device id>.<RELAY_DOMAIN>` (the
  LAN address in the first label), renews 30 days before the 90-day certificate ends (no restart:
  `setSecureContext`), keeps serving with the stored certificate offline, and forgets key and certificate when
  revoked. `NODE_ENV=production` turns HTTPS on and refuses `RELAY_HTTPS=off`; with HTTPS on, the console is also
  served over plain HTTP on `127.0.0.1:RELAY_CONSOLE_PORT` (4101) for the venue PC itself. The console warns while
  a certificate is missing, and the tablet QR codes carry the hostname. The cloud signs with a Tably CA
  (`RELAY_CA_CERT` / `RELAY_CA_KEY`, ECDSA P-256; `pnpm --filter @tably/api relay:ca <domain>` makes one, limited
  to that domain by a name constraint; no CA: 503
  `CERTIFICATES_UNAVAILABLE`). Certificates are built with `node:crypto` (`apps/api/src/relay/certificates.ts`; a
  test checks them with Node's X509 parser and a real TLS handshake).
  **Still to do before a pilot**:
  1. **Trust**: tablets trust the Tably CA only if it is installed on them (an MDM profile, or by hand; steps in
     `docs/tablet-certificates.md`). The CA is limited by a name constraint to the Relay domain (no IPs), and the API
     refuses a CA that isn't, so a leaked key cannot sign for other sites. For unmanaged tablets, the plan in that
     document: a public CA through ACME DNS-01 done by the cloud, behind `RelayCertificateIssuer`, with the Relay
     sending a CSR instead of a bare public key, a dedicated domain, wildcard DNS, and rate limits in mind.
  2. **DNS**: `<a-b-c-d>.r<id>.<domain>` must resolve to `a.b.c.d`. That needs a wildcard DNS service for the
     domain that answers the address in the name (sslip.io-style), with a long TTL, **and** it must work without
     internet: add a local DNS entry on the venue router so tablets resolve it offline. Router steps and the
     fallbacks for routers that can't (another router, a LAN DNS server via DHCP, mDNS from the Relay with the Tably
     CA, hosts entries on Windows devices only) are in `docs/venue-network.md`; the public wildcard DNS is not set
     up yet, so today the local entry is needed online too.
- ~~**Device-token auth on every Relay request**~~ (done): one hook (`requireDevice` in `apps/relay/src/auth.ts`)
  checks `x-device-token` on every `/api/v1` request before anything else, reads included (menu, floor, kitchen
  board, receipts) and repeats answered from the command log; only `GET /venue` and `POST /devices/pair` (the
  one-time code) are open. A staff token works only with the token of the tablet it was issued on, and a stored
  command answer goes back only to the tablet that sent the command (`commands.device_id`). The terminal now sends
  its device token on every call.
- ~~**Relay console sign-in**~~ (done): once paired, the console asks for the PIN of a manager (staff with
  `devices:manage` in the HQ copy, checked against the snapshot's hashes with the same lockout as tablets). The
  session is an httpOnly `tably_console` cookie (HS256 with the Relay's secret, `SameSite=Strict`, 15 min, renewed
  on use; `Secure` over HTTPS) and the console signs out after 15 idle minutes. Console routes stay loopback-only
  on top of that. Unpaired, the pairing code needs no PIN (there is no staff yet).
- **PIN hashes on the Relay disk** (intended, so staff can sign in offline): the snapshot carries argon2id PIN
  hashes and device-token hashes, stored in the Relay's SQLite file. Before a pilot the venue PC needs disk
  encryption and an OS account only the venue manager uses: the steps are a checklist in `docs/venue-pc-setup.md`
  (to be done at each venue; nothing in code checks it). Revoking a Relay in HQ already makes it delete its copy
  (and now its TLS key) at its next cloud check.
