# A Relay paired again, one settings page, HQ's kitchen (plan, 2027-01-02)

Three pieces of work on branch `phase-1`, one local commit each. Nothing here changes prices, tax, how payments are
booked, journal entries, stock or permissions.

## Part 2. A Relay PC that is paired again never takes a second payment

**The problem.** A PC that was replaced keeps its bills in SQLite. Paired again, it skipped every bill it already had
(`takeOver`), so a bill paid on the other PC was still open on its till, and the till took the money again. The cloud then
set the second payment aside, but the guest had paid twice.

**What counts as old.** Everything in `live_orders` and the open drawer, at the moment a newly paired Relay gets its first
HQ copy. Before that the Relay has sent all it had (`drainAndForget` gives up its credential only when nothing waits), so
the cloud has each record: booked, or set aside for HQ. A Relay that was not paired again never gets there, and works as
before, also offline.

**What is live is what Tably has** (built; the rules are in `docs/relay-plan.md` §8.9). With the first answer everything the PC kept is set
aside in SQLite (`live_holds`, new), and the bills, the drawer and the tickets that came with the answer are live. The rest is asked
for right after it (`POST /relay/compare`, signed, 50 at a time, newest first).

| Hold       | Means                                                                           | On the till                                                          |
| ---------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `compare`  | not compared with Tably yet                                                     | can be looked at; no change, payment, refund or print (409)          |
| `conflict` | both sides have something the other lacks, or a change waits in HQ              | the same; Tably's version is shown, the list says what each side has |
| `settled`  | only this PC had it, and a manager kept Tably's version, which has no such bill | kept and shut; no longer listed                                      |

- They agree: Tably's bill is the live one and the PC's copy goes. They do not: both stay, the PC's beside it.
- First idea, changed while building: a conflict would leave the PC's own bill live. Then its table, its number and its kitchen tickets
  would stand in the way of what the venue does now, so Tably's is the live one everywhere.
- The line drops in between: people sign in, and take new orders and payments. The old bills stay shut, also after a restart.
- A change a tablet made offline to a shut bill waits on the tablet and is sent again.
- **Drawer and people clocked in**: the same. A drawer is never shut for its cashier: Tably's goes on, with a note that cash is missing from it.

**In the cloud.** `orders.relay_device_id` (new, null = nobody) is the Relay that wrote a bill last. An event of another Relay that
does not build on the newest bill is set aside (`CHANGED_ELSEWHERE`) instead of written over it. A late kitchen tap of a replaced
Relay never undoes a newer one.

**News for the Relay that is running.** The answer to a batch has a mark (`othersMark`) that changes when another Relay of the venue sent
something late, or HQ settled something. Then the Relay asks what it was (`GET /relay/news`) and compares those bills.

**How a manager ends a conflict.** HQ > Devices > Relay sync: "Retry" as today, or, new, **"Keep Tably's version"** with a reason:
what waits for that bill is closed without being booked, kept with who and why. It posts nothing. Needs `devices:manage`, as the page does.

**Publishing order**: database, then API and HQ, then the Relay (0.1.11, not released). With an older cloud old bills stay shut: safe.

## Part 3. One page "Taxes & currency"

- `/settings`, in the order Taxes, Currency, Business. `/settings/second-currency` leads to `/settings#second-currency`.
- The page opens for `business:manage` or `currency:rate`. The loader asks the API only for the parts the person may see.
- "Save changes" belongs to one form (taxes and business). Rate, rounding and on / off are forms of their own beside it, each with its own
  state: saving one leaves what was typed in another.
- No change to the database or the API.

## Part 4. HQ's kitchen is the kitchen screen

Built. The rows are in `docs/design-map.md`, "HQ kitchen".

- One shared place: `packages/ui/src/kitchen/` (rules, lanes, cards, dialogs, station cards, reading and tapping). Both apps draw the board from it and keep
  only their frame: how they sign in, which server they ask, and how they say that a line is down.
- The kitchen screen stays dark; HQ follows its own light or dark look, with the same tokens.
- HQ can do what the kitchen screen can: tap an item and undo it, "Can't make this" and take it back, 86 an item. At a Relay location each
  is asked of the Relay (`hq_kitchen_commands`), as "Bump" was.
- "Kitchen orders" is the compact list of the same tickets in the same three steps, with its station filter. It never had a search.
- "Kitchen stations" has the start page's cards. A card opens its station on the display.
- Tickets of earlier days stand at the end of their lane, in the same way in both, and are in no number.
- No action button: while the Relay is offline, when it is too old, or when the organisation only reads. The page says which, and how old its picture is.

**Choices.**

- "Mark served" has no place on the kitchen screen's board (the waiter says it on the till). HQ had it, so it moved to "Needs attention" on Kitchen stations:
  food that waits 5 minutes or longer.
- Without a Relay a tap in HQ shows at once, as on the kitchen screen. With one it shows when the Relay made it: HQ must not show what may still be refused.
- Selling out from HQ's kitchen needs the right to change the menu, as everywhere in HQ. The kitchen screen has no such rights and keeps its button.
- "Ready" on a station's card counts bills still open, as on the kitchen screen. Food of a bill that was paid meanwhile is named in the figure "Ready to serve".
- No database change. The kitchen screen's board now also carries the server's time, the location's time zone and the tickets of earlier days; an older Relay does not
  send them, and the screen works as before.

## Order

Part 2, 3, 4, one commit each with its tests; then the local data (backup first), pictures, the full run on Node 24, documents, restart.

## What was done on the local copy (2027-01-02)

The old "Bar 1" ticket (paid on Dec 30, never cooked) stood in HQ only: the local Relay had been paired before a takeover brought such bills along.
After a backup of both, the Relay was revoked in HQ and paired again with its new code. Nothing was waiting on it, so nothing was set aside; both
screens show the same two tickets of Dec 30 since. Bills, payments, journal entries, stock movements and drawers have the same number of rows as in the backup. No ticket was
edited by hand.

## Checks (2027-01-02, Node 24)

Lint, typecheck and build of every package; 905 unit tests in 14 packages; 1,120 API tests in 88 files; `pnpm test:e2e:fresh` whole: 125 browser tests, all on the
first try.

## Seen on the way, not changed

- **A tablet or kitchen screen that was paired on a Relay keeps working there after HQ revoked it.** HQ's copy no longer names it, but the Relay also accepts
  its own record (`tablets`, `findDevice` in `apps/relay/src/auth.ts`). `docs/relay-plan.md` §6 says that a revoked tablet simply disappears. Older than this work.
- HQ cannot take a revocation back: the device is paired again instead.
