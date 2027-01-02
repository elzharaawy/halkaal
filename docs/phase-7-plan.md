# Phase 7 plan: subscriptions and the online storefront

Status: **approved** (2026-12-22): the answers to the seventeen questions in §14 are written into the plan (all as
recommended, with additions to 2, 5 and 6). **Changed 2026-12-23: Stripe is skipped for now** (§0).

## 0. Change of plan (2026-12-23): no Stripe for now, online orders are pay at pickup

- **Stripe and online card payments are postponed.** The `PaymentProcessor` interface, the fake processor and the
  Stripe adapter built in slice 2 stay in the code, **switched off**: nothing new is built for Stripe or for taking cards
  online. Production can start with no payment processor at all (`PAYMENT_PROCESSOR=none`); HQ then hides the card
  buttons (change plan, payment card, invoices) and tells the owner how to contact Tably to pay.
- **Subscriptions are kept by hand.** Tably's operator activates, extends or cancels an organisation's plan with an
  operator command (schema owner, like `plans:set-price`), which records who, when and why. **Built (2026-12-23):**
  `pnpm --filter @tably/api subscription:manual <org> activate|extend|cancel --by --reason [--plan] [--until] [--yes]`
  (dry run without `--yes`; `src/billing/manual.ts`), `subscription_changes` (tenant table, insert-only, the app reads
  only), processor `manual` with `current_period_end` = paid until; `PAYMENT_PROCESSOR=none` (production's default) and
  `BILLING_CONTACT`; HQ's plan page shows "Paying for Tably" with the contact and the banner says "How to pay". Entitlements, the 14-day
  grace and the read-only state (§14.6) work as before; a plan kept by hand that runs past its paid-until date is
  treated as past due.
- **Online orders are "pay at pickup".** The guest checks out with a name and phone number (no card); the order waits in
  the cloud until staff **accept** it (then it becomes a normal takeaway order, sent to the kitchen) or **reject** it
  with a reason; one nobody accepts in time **expires**. The guest follows it on a status page with an unguessable
  address. Staff take the payment at the till with the normal methods, so the sale, tax, tips, stock deduction and the
  books post exactly as for any POS order (`saleEntry`, `deductForSale`), on the day it is paid. An unpaid, rejected or
  expired online order posts nothing.
- **What is postponed:** slice 5 (payments account) as a whole; from slice 6 the online payment, `online_payments`, the
  payment webhook and `onlineSaleEntry`; from slice 8 refunds through the processor, payouts, account 1030 and the
  processor-vs-books checks (refunds of online orders use the till's refund, as they were paid there). §2, §7, §11
  "Online payments" and §12 describe the online-payment design for when it returns; where they disagree with this
  section, this section wins for now.
- **Why the plan's answer to §14.8 changes:** without online payment, pay at pickup is the only way to take online
  orders. The risks named there (spam, no-shows, a kitchen that cannot trust a ticket) are met by staff accepting each
  order before it reaches the kitchen, rate limits, a cap on open orders per phone number, slot capacity and the
  pause switch (§11, slice 6).

Same shape as `docs/phase-5-plan.md` and `docs/phase-6-plan.md`: one main decision, the rules in pure packages, the
books, then slices that are each one commit with all checks green and `pnpm test:e2e:fresh` passing. Terms and
conventions come from `CLAUDE.md` (integer money, UUIDv7, `withTenant` + RLS, posted entries are immutable, US dollars
only, sales tax on top, the server prices every line, one writer per location, every money flow posts a balanced entry).

## 1. Goal

Two things a restaurant group needs before Tably can be sold and before guests can order from it:

- **Subscriptions**: an organisation picks a Tably plan, starts on a trial, pays Tably by card every month, and sees its
  invoices; what a plan includes (locations, the storefront, the Relay, payroll) is enforced by the API. "Subscriptions"
  here means **restaurants paying Tably**; subscriptions sold to guests (memberships, meal plans) are §14.1.
- **The online storefront**: each location gets a public page with its menu, opening hours and pickup times; a guest
  builds an order, pays online by card, and the order reaches the kitchen display (and the kitchen printer) like a
  POS order, with the sale in the books on the trading day it was paid, refunds from HQ, and the payment processor's
  payouts reconciled to the bank.

## 2. The main decision: Tably never touches card data, and the restaurant is the merchant

- **A payment processor holds every card** (Stripe first, **test mode only**, §14.2). Guests type card details only into
  the processor's hosted fields or page; Tably's servers, logs and database never see a card number, so Tably stays in
  the lightest PCI scope (SAQ A). Tably stores the processor's ids (payment, refund, payout, connected account) and
  amounts, nothing more.
- **Behind a `PaymentProcessor` interface.** Everything in Tably talks to the interface; only the Stripe adapter
  (`apps/api/src/billing/stripe.ts`) imports Stripe's SDK, and a lint rule and a test keep it so, so a processor for a
  country Stripe does not serve is a new adapter, not a rewrite. A **fake processor** (same interface, its own signed
  webhooks and a small hosted test page) runs development, the tests and e2e, so nothing needs a Stripe key to build or
  test.
- **Two separate relationships with the processor**, never mixed:
  1. **Tably bills organisations** for subscriptions from Tably's own processor account (customers = organisations).
     That money is Tably's revenue and never appears in a tenant's books.
  2. **Each business connects its own processor account** (a connected account) and is the **merchant of record** for
     its guests: guest money settles to the restaurant's account, disputes and payouts are the restaurant's, and Tably
     takes no cut in this phase (§14.4).
- **The cloud owns online orders until they are paid.** An unpaid online order never reaches a kitchen. Once paid it
  becomes a normal order at the location: in the cloud on a cloud location, or pulled by the Relay on a Relay location
  (§9), so the one-writer rule from phase 2 still holds.
- **Prices, tax and totals are the server's**, from the location's POS menu through the same `@tably/pos-core` rules the
  terminal uses. The storefront sends menu item ids, modifier option ids and quantities, never an amount; the amount the
  processor is asked to charge is the server's total.

## 3. Words

| Word                  | Meaning                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Plan**              | What an organisation pays Tably for: a monthly price per location and the features it includes.                    |
| **Subscription**      | One organisation's plan, its status (trialing, active, past due, cancelled) and its billing period.                |
| **Entitlement**       | A feature or limit the subscription allows (`storefront`, `relay`, `payroll`, `locations: 3`), checked by the API. |
| **Storefront**        | A location's public ordering page: slug, published or not, hours, pickup settings, look.                           |
| **Quote**             | The server's price of a cart: lines, modifiers, tax, total, the pickup time it can make. Never stored as an order. |
| **Online order**      | A guest's order from the storefront, from "awaiting payment" to collected; becomes a POS order once paid.          |
| **Connected account** | The business's own account at the processor, where guest money goes.                                               |
| **Payout**            | The processor sending a business's online takings, less fees, to its bank.                                         |
| **Status link**       | The guest's link to their order's progress: carries a random token, not the order id.                              |

## 4. Money, time and rules

- Money stays integer cents; every amount sent to the processor is the server's total in cents. Sales tax is added on
  top with `computeTax()`, per line, like the POS.
- Pickup times are in the location's time zone; an order belongs to the **trading day it was paid** (`tradingDay()` of
  the payment time), so reports and the books agree with phase 5.
- Opening hours and pickup slots are per location (`storefront_hours`, exceptions for holidays). A slot has a capacity
  (orders per 15 minutes) so a rush cannot swamp the kitchen (§14.13).
- Online availability: the menu the storefront shows is the location's POS menu minus items marked "not online" and
  anything 86'd on the KDS (already a location override, so it disappears at once).
- Plans are priced per location per month; a subscription is charged in advance for the month; adding a location
  mid-month is prorated by the processor. Tably works out none of the subscription maths itself.

## 5. Rules in pure packages

- `@tably/pos-core` gains `quoteOnlineOrder(menu, cart, hours, now)`: the same `priceLine` / `buildOrder` maths, plus
  availability, modifier min / max, quantity limits and the next pickup slot. The API uses it for quotes and again at
  checkout (the price is re-done, never trusted from the quote).
- `@tably/domain` gains `storefront.ts` (schemas for the public projection, cart and quote; slug rules; `PICKUP_SLOT_MINUTES`),
  `plans.ts` (`PLANS`, `FEATURES`, `entitled(subscription, feature, now)` with the grace rules of §14.6) and
  `online-orders.ts` (the status machine: which move is allowed from which status).
- `@tably/ledger` gains `onlineSaleEntry` (§7), `onlinePayoutEntry` and `onlineRefundEntry` (the refund entry reuses
  `refundEntry` with 1030 as the tender).

## 6. Data model (Postgres; every table a tenant table unless noted)

| Table               | Level        | What it holds                                                                                                                                                     |
| ------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plans`             | **global**   | Plan key, name, monthly price per location, features, the processor's price id. Seeded, read-only for `tably_app`.                                                |
| `subscriptions`     | organisation | Plan, status, trial end, current period, processor customer and subscription ids, cancel at period end. One per organisation. Only the webhook handler writes it. |
| `processor_events`  | **global**   | **Insert-only**: every processor webhook event id, type, received time and the outcome; unique on event id, so a replay is ignored.                               |
| `storefronts`       | location     | Slug (unique, global index), published, display name, description, logo, pickup lead minutes, slot capacity, tips on or off, contact phone shown.                 |
| `storefront_hours`  | location     | Weekly opening periods and dated exceptions (closed, special hours).                                                                                              |
| `menu_items.online` | business     | New column: shown on the storefront (default true).                                                                                                               |
| `payment_accounts`  | business     | The connected account id, its status (onboarding, enabled, restricted), charges and payouts enabled, last checked. No bank or card data.                          |
| `online_orders`     | location     | Status, guest name, phone, e-mail, pickup time, notes, the quote's lines and totals (snapshots), status token hash, the POS order id once accepted.               |
| `online_payments`   | location     | **Insert-only**: processor payment id, amount, tip, fee once known, captured time, the sale entry. Unique on the processor id.                                    |
| `online_refunds`    | location     | **Insert-only**: processor refund id, amount, reason, who, the refund entry.                                                                                      |
| `processor_payouts` | business     | **Insert-only**: payout id, arrival date, gross, fees, net, the entry. Unique on the payout id.                                                                   |

Every new tenant table follows the `CLAUDE.md` checklist (composite FKs, RLS list, `TENANT_TABLES`). Guest contact
details live on the online order only (no guest accounts this phase, §14.9) and are blanked by a retention job (§11).

## 7. The books

- New accounts: **1030 Online payments clearing** (asset: money the processor holds for the business) and the existing
  **6400 Card processing fees**. Added to `US_HOSPITALITY_CHART` and by migration to existing charts; 1030 is a system
  account (no manual lines).
- **Online sale** (`onlineSaleEntry`, source `online_order`, dated the trading day of the payment): Dr 1030 the amount
  charged (total + tip); Cr revenue per line's account, Cr 2100 sales tax, Cr 2200 tips. It is posted when the processor
  confirms the payment (§12.2), in the same transaction that makes the POS order, so a paid order always has its entry
  and never two (source unique index, plus `online_payments` unique on the processor id).
- **Refund**: the phase 1 refund rules (`planRefund`, the last of a line gives back what is left) with the tender 1030,
  dated the day of the refund.
- **Payout** (`onlinePayoutEntry`, source `processor_payout`): Dr 1100 net, Dr 6400 fees, Cr 1030 gross, dated the
  arrival date. The fees come from the processor's balance transactions, never estimated.
- **Stock**: a paid online order deducts stock like any sale (`deductForSale`), in its savepoint.
- Invariants, checked by the hourly reconciliation job: 1030's balance = paid online sales − refunds − payouts (the
  processor's pending balance); every succeeded processor payment has exactly one online payment row and one sale entry;
  no POS order made from an online order lacks a payment.
- Tably's subscription charges are Tably's revenue and are not posted to tenant books; the owner gets a monthly invoice
  (PDF from the processor) to enter as a bill if they want (§14.16).

## 8. Who may do what

- `billing:manage` (new; owners only, never grantable to another role this phase): change the plan, payment card (in
  the processor's hosted portal), cancel. Everyone signed in to HQ sees the plan's name and any past-due banner.
- `storefront:manage` (new; owners and managers business-wide): storefront settings, hours, publish / unpublish, the
  "online" flag on menu items. Location managers may pause online orders for their location.
- `payments:online` (new; owners): connect or disconnect the processor account.
- Refunds of online orders use the existing `payments:refund` (or manager approval), from HQ or the terminal's closed
  bills.
- The kitchen and the terminal may **pause online orders** for the location for 15 / 30 / 60 minutes (a busy kitchen),
  no permission beyond `pos:use` / `kds:use`.

## 9. Relay locations and offline

- The storefront always needs the cloud, and an order is only useful if the kitchen will see it. So a Relay location
  accepts online orders only while its Relay has been seen in the last 2 minutes (`relaySyncState` not offline); else
  the storefront shows "Online ordering is paused" and quotes are refused (409 `LOCATION_OFFLINE`).
- A paid online order at a Relay location waits in the cloud as `paid`. The Relay pulls it with a signed
  `GET /relay/online-orders?since=` on its sync loop (every few seconds while there are any), creates the live order and
  kitchen tickets in its own `Store.write`, prints the ticket, and emits `order.opened` / `order.sent` events carrying
  the online order id; the cloud marks it `accepted` when the Relay acknowledges it.
- The sale entry is posted by the cloud when the payment succeeds (the money is already the processor's), not by the
  Relay's `payment.captured`: the Relay's order carries a pre-paid online tender and its closing event says so, so the
  cloud's event apply skips posting it (the journal source unique index backs this up).
- If the Relay goes away after payment but before it pulls the order, the order stays `paid` and HQ shows it on
  `/devices/sync` and the storefront's order list; after 10 minutes the guest's status page says the restaurant has
  been told, and HQ can refund it.

## 10. Screens and designs

Slice 0 draws boards in `docs/design/07 storefront/` (same generator as phases 4 to 6) and adds them to
`docs/design-map.md`:

- HQ: Settings > Plan and billing (plan, usage, invoices, past-due banner), Storefront (settings, hours, preview,
  publish), Online orders (list, detail, refund), Payments account (connect, status).
- Storefront (`apps/storefront`): location page (menu by category, hours, pickup time), item dialog (modifiers),
  basket, checkout (contact, pickup time, tip, the processor's payment fields), order status page.
- Terminal and KDS: online orders marked as such on tickets and the floor's order list; a "Pause online orders" switch.

## 11. Security

### Public pages

- **A separate site and origin.** The storefront runs on its own registrable domain (for example
  `<slug>.<storefront domain>`), never HQ's, so HQ's session cookie can never be sent to or read by it, and a bug on a
  public page cannot act as a signed-in HQ user. The storefront has no session cookie at all; the basket lives in the
  browser's storage.
- **A public API namespace with its own guard.** `/api/v1/public/*` is a separate Fastify plugin: no JWT, its own rate
  limits, its own response schemas. It resolves the tenant from the slug through one `SECURITY DEFINER` function
  (`public_storefront_by_slug`: published storefronts only, returns the org, business and location ids and the public
  fields) and then works inside `withTenant` like every route, so RLS still applies. It is the only new cross-tenant
  read, listed in `CLAUDE.md` with the others.
- **Allow-listed projections.** Public responses are built from explicit schemas (menu item name, description, price,
  modifiers, photo, allergens): no costs, recipes, stock, staff, internal notes, account codes or other locations.
  Zod response schemas strip anything else, and a test asserts the public menu's JSON has only the allowed keys.
- **Rate limits and abuse.** Per IP and per storefront on quotes and checkout (`@fastify/rate-limit`, already in the
  API), a body size limit, at most 50 lines and 50 of each. Checkout is protected by a bot check (§14.15). Unpaid
  orders expire after 15 minutes and never reach the kitchen, so spam costs the restaurant nothing.
- **Unguessable guest links.** The status page uses a random 128-bit token (stored hashed), not the order id: UUIDv7 ids
  are time-ordered and must not be guessable handles to someone's name and phone number. Status pages show the first
  name and pickup time only.
- **Content Security Policy and headers.** A strict CSP (scripts from the storefront and the processor's script origin
  only, no inline script, `frame-ancestors 'none'`), HSTS, `X-Content-Type-Options`, `Referrer-Policy:
strict-origin-when-cross-origin`. Menu text is rendered as text (no HTML from owners); photos are served from Tably's
  storage after a type and size check, never hot-linked.
- **Caching that cannot leak.** The menu and hours are cacheable for a short time (shared caches may hold them); quotes,
  checkout and status pages are `Cache-Control: no-store`. Nothing with guest data is ever cached.
- **No enumeration help.** Unpublished and unknown slugs answer the same 404; errors on public routes never include
  internal ids or stack traces.
- **Personal data.** Only what pickup needs: a first name, a phone number or e-mail for "your order is ready", optional
  notes. Logs redact them. A daily job blanks guest contact details 90 days after collection (§14.10); the order and its
  amounts stay for the books.
  **Built (2026-12-23).** BullMQ `online-guest-retention` (hourly, `online/retention.ts`, targets from
  `online_guest_retention_targets(before)`) replaces, 90 days after the order was placed (`GUEST_DATA_RETENTION_DAYS`;
  pickup is within a day of it), the guest's name with "Guest", the phone with an empty string, the order note and every
  line note with nothing, and drops the request hash (it was taken over the guest's details), setting
  `online_orders.anonymised_at`; the POS order's note (it named the guest, phone and note) becomes "Online order" and its
  lines' notes are cleared. Amounts, lines, payments, stock and journal entries are not touched (test: the books, payments
  and orders compare equal before and after). A waiting order is skipped (it expires within minutes). The guard trigger
  allows exactly that change, once, and the check `online_orders_anonymised_check` keeps the shape. A Relay clears its own
  copy the same way (`forgetGuests`, at start and hourly, online or not: the claim row goes, the live order's note and
  line notes are cleared, nothing is emitted), and a late Relay event for an order already anonymised in the cloud is
  scrubbed on apply. Events held in `sync_quarantine` lose the same details (`scrubQuarantine`: the order's note and line
  notes inside order, payment and refund events; ids, lines, prices, payments and versions stay, so they replay as
  before), at anonymisation and when held later (slice 9).

### Online payments

- **Hosted card fields only** (the processor's Payment Element or hosted page): card data goes from the guest's browser
  to the processor; Tably never receives it, so nothing on Tably's side can log or leak it.
- **The amount is the server's.** Checkout re-prices the basket with `quoteOnlineOrder`, writes the online order, and
  only then asks the processor for a payment of exactly that total, with the online order id in its metadata and an
  idempotency key derived from the online order, so a retry never creates a second charge.
- **Webhooks are the only source of truth.** A payment counts when a signed webhook says it succeeded: the signature is
  checked with the endpoint secret, events older than 5 minutes are refused, each event id is recorded once in
  `processor_events` (a replay does nothing), and the handler re-reads the payment from the processor before acting.
  The guest's browser saying "paid" changes nothing.
- **Amounts are checked again on arrival.** The webhook handler compares the processor's amount and currency with the
  online order's total; a mismatch puts the order in HQ's attention list instead of the kitchen.
- **Connected accounts are linked only by the processor's onboarding flow**, started from HQ by someone with
  `payments:online`, with a state value bound to the session; Tably stores the account id the processor returns, never
  one typed in. A business can only charge into its own account.
- **Refunds** go through the API with `payments:refund` (or approval), never more than what is left (`planRefund`), with
  idempotency keys; the refund entry is posted when the processor confirms it.
- **Disputes**: a dispute webhook puts the order on HQ's attention list with the deadline; responding happens in the
  processor's dashboard this phase.
- **Secrets**: processor keys and webhook secrets come from the environment (required in production, like
  `SESSION_SECRET`), are never sent to a browser except the publishable key, and can be rotated without downtime (two
  webhook secrets accepted during a rotation).
- **Test mode first**: every environment but production uses the processor's test mode; production keys are refused
  outside `NODE_ENV=production`.
- **Subscriptions billing** uses the same rules: Tably's checkout and customer portal are the processor's hosted pages,
  status changes come only from verified webhooks, and entitlements are checked in the API (never only in the UI). A
  lapsed subscription never deletes data and never stops a venue's POS in the middle of service (§14.6).

## 12. Order lifecycle

**For now (pay at pickup, §0):** quote (as below) → **checkout** (`POST /public/storefronts/:slug/orders`: name, phone,
pickup slot, an idempotency key; re-priced; stored as `pending` with an expiry) → **accepted** by staff (a takeaway POS
order with the lines as priced at checkout, sent to the kitchen) or **rejected** (with a reason) or **expired** (nobody
accepted it in time) → paid at the till like any order. The steps below are the online-payment design, postponed.

1. **Quote** (`POST /public/storefronts/:slug/quotes`): server prices the basket, gives the next pickup slots. Nothing is
   stored.
2. **Checkout** (`POST /public/storefronts/:slug/orders`): re-priced, stored as `awaiting_payment` with a 15-minute
   expiry; the processor payment is created for the total; the page shows the hosted fields.
3. **Paid** (webhook): in one transaction the online payment row, the sale entry and, on a cloud location, the POS order
   (type `online_pickup`, lines as snapshots, sent to the kitchen at once or at the slot's start minus the prep time);
   on a Relay location the order waits for the Relay (§9).
4. **Accepted / ready / collected**: the kitchen bumps it (ready: the guest is told by e-mail or SMS, §14.11), the
   terminal marks it collected.
5. **Expired** (never paid), **cancelled before acceptance** (refunded in full automatically) or **refunded** later from
   HQ.

## 13. Slices (each its own commit, all checks green)

0. **Designs and decisions** (done, 2026-12-22): answers to §14 written in; boards in `docs/design/07 storefront/`, entries in
   `docs/design-map.md`.
1. **Plans and entitlements** (no billing yet): `plans` (global, seeded with placeholder prices, `plans:set-price`, the
   production start check), `subscriptions` (one per organisation; migration gives existing organisations a 30-day Pro
   trial, the seed new ones), `@tably/domain` `plans.ts` (`PLAN_FEATURES`, location limits, `accessOf(subscription, now)`:
   full / grace / read-only, `entitled`), `requireFeature(feature)` in the API on the routes that make locations, pair
   Relays, start stock items and first counts, and send pay runs (storefronts join in slice 3); `GET /plans`, `GET
/me/subscription`; HQ Settings > Plan & billing (read-only). Tests: each feature refused without its entitlement, the
   location limit, trial and grace rules, the production check.
   **Built (2026-12-22).** As planned, plus `subscriptions.location_limit`: a limit Tably's operator may set for one
   organisation (a negotiated deal), else the plan's (Core 2, Pro 5 venues; head offices do not count). The dev seed
   sets 1000 for the demo organisation, which browser tests keep adding locations to. **Since 2026-12-24** every route of a
   feature is refused outside the plan, not only the ones that start something (`billing/plan-guard.ts`); after a
   downgrade the records already there stay open to view and export (the exceptions are listed in
   `plan-guard.test.ts`). Stock items and counts of either
   kind need `inventory`; finishing or reversing a pay run already made is never refused.
2. **Subscription billing**: the `PaymentProcessor` interface, the fake processor and the Stripe adapter (test keys only);
   the processor's checkout and customer portal from HQ (`billing:manage`, owners), the webhook route (raw body,
   signature, 5-minute window, `processor_events` once per event id, the subscription re-read from the processor so
   out-of-order events cannot go backwards), invoices list, past-due and read-only banners, e-mails to owners through
   `Mailer` when a subscription goes past due or is cancelled, and the read-only guard with its exceptions (§14.6).
   Tests against the fake processor (signatures, replays, out of order, every status, the guard and its exceptions) and
   the Stripe adapter's webhook check and mapping with Stripe's own test signatures (no network).
   **Built (2026-12-22).** As planned. The Stripe adapter calls Stripe's REST API with `fetch` (no SDK, so no new
   dependency); the fake processor serves its own checkout and portal pages from the API (failed payment, paying the
   open invoice and cancelling are buttons there) and delivers its signed webhooks to the API's own route. A plan change
   is a new checkout; the old subscription ending afterwards is recorded as `superseded`. The read-only guard covers
   every API route for HQ sign-ins; `/auth/*` and billing stay open. Tested against the fake processor and, for Stripe,
   against a stand-in `fetch` and Stripe-style signatures; running against Stripe needs the test keys in
   `apps/api/README.md`. Checkout refusing a placeholder price (409
   `PRICES_NOT_SET`) is tested with a production app whose plan is put back to its placeholder after it started.
3. **Storefront settings and the public menu**: `storefronts`, `storefront_hours`, `menu_items.online`, HQ Storefront page;
   the public plugin (`public_storefront_by_slug`, rate limits, projections, 404 rule), `GET /public/storefronts/:slug`
   and its menu; `apps/storefront` renders the location page (SSR, CSP and headers, short caching). Tests: projection
   keys, unpublished = unknown, RLS, headers.
   **Built (2026-12-22).** As planned. A storefront's page is `<storefront site>/<slug>` for now (the slug is unique across
   Tably); the per-business subdomain of §14.17 comes with the storefront domain. The storefront site calls the public API
   from its server only, so the browser never talks to the API; its CSP (per-page nonce, no inline script without it,
   `frame-ancestors 'none'`) is sent by production builds, as the dev server injects unsigned scripts. A storefront whose
   organisation's plan has no storefront, or is read-only, answers the same 404 as an unknown one; HQ can still set it up
   and unpublish it. HQ takes several opening periods a day, also past midnight (2026-12-23: a period belongs to the day it opens, its
   closing minute goes up to 2880, at most 24 hours; overlaps are checked across days and the week's end; pickup slots and
   the guest page's "Open now until 02:00" read yesterday's late period too). The `storefront-settings` board's
   location tabs are not built (HQ has no location tabs yet): the Storefront page is linked from the locations list.
   Tests check every key of the public answers against the allow-list, that no ids, staff, e-mails, account codes or
   station names of either test organisation appear, that one organisation's storefront never shows the other's menu,
   the published-only lookup and RLS on the tables, the 404 rule, headers and the rate limit; the browser test sets up,
   publishes and unpublishes the demo storefront and checks the page's CSP has no violations.
4. **Basket and quotes**: `quoteOnlineOrder` in pos-core (property tests: totals = sum of lines, tax per line), pickup
   slots and capacity, the item dialog and basket in the storefront, `POST .../quotes`. Still no orders.
   **Built (2026-12-22).** As planned. A quote does not refuse a basket with a line that no longer fits (an item 86'd or
   hidden, options changed): it prices the rest and lists those lines as `problems`, so the guest can fix the basket;
   checkout (slice 6) will require none. Pickup is today or tomorrow (local), at most 48 slots; capacity counts nothing
   yet, as there are no online orders until slice 6 (the rule is in `pickupSlots` and tested). The storefront prices the
   basket through its own server, so the API sees the storefront's address: `TRUST_PROXY` must name the storefront's
   servers and the load balancer in production for the per-guest rate limit (30 quotes a minute per guest and
   storefront) to count guests. The public storefront carries `orderingOpen` (false while a Relay location's Relay is out
   of reach). Tests: property tests of the totals and tax per line, slots across DST, closed days and full slots; the
   API refuses prices from the browser and oversized baskets, never names another business's item, and answers 409
   `LOCATION_OFFLINE`; the browser test adds an item through its dialog, sees tax and total from the server, keeps the
   basket across a reload and empties it.
5. **Payments account** (**postponed**, §0): connect the processor account from HQ (`payments:online`), `payment_accounts`, its status from
   webhooks, accounts 1030 (and 6400 for existing charts) by migration; HQ shows whether online payments can be taken.
6. **Checkout and online orders on cloud locations, pay at pickup** (changed by §0): `online_orders`, checkout with name
   and phone (idempotency key, re-priced by the server, the slot's capacity, per-phone cap on open orders, rate limits),
   the order waiting for staff to accept or reject it before it reaches the kitchen, the POS takeaway order and kitchen
   tickets on accept, the guest's status page with its unguessable token, expiry of orders nobody accepts, HQ Online
   orders list and the pause switch. Payment is taken at the till, so sale, tax, stock and books post as for any order.
   Tests: a double click or retry never makes two orders, the price is always the server's, an unpaid, rejected or
   expired order posts no sale, a status page cannot be guessed. **Postponed** (§0): `online_payments`, the payment
   webhook and `onlineSaleEntry` (online card payments).
   **Built (2026-12-23), pay at pickup.** `online_orders` (tenant table; lines and totals as priced at checkout never change,
   the status moves forward from `pending` once, no DELETE: triggers). Checkout (`POST /public/storefronts/:slug/orders`)
   takes an idempotency key per checkout from the browser: the same key and request answer the same order and token
   (200), the same key with another request is 409 `IDEMPOTENCY_KEY_REUSED`; checkouts of a location queue on an advisory
   lock, so the slot capacity (online orders now fill slots) and the cap of 2 open orders per phone number (normalised,
   409 `TOO_MANY_OPEN_ORDERS`) cannot be raced past; 10 checkouts per 10 minutes per guest and storefront, the status page
   60 a minute per guest. The status token is an HMAC of the order id under a key from the server's secret (256 bits); only
   its SHA-256 is stored, found through `public_online_order_by_token()`. Staff (`pos:use`, location scope) accept (a
   takeaway order with the checkout's lines and prices, its note naming the guest and pickup time, sent to the kitchen),
   reject with a reason the guest sees, or let it expire after 10 minutes (BullMQ `online-order-expiry` every minute through
   `online_order_expiry_targets(now)`, and on every read). Pause: `storefronts.paused_until` (15 / 30 / 60 minutes), 409
   `ORDERING_PAUSED`. A Relay location took no online orders until slice 7 (built: below). HQ `/online-orders` (design `online-orders` with pay-at-pickup tiles);
   the storefront's checkout is inside "Your order" (no separate checkout page, as there are no card fields) and the status
   page is `/:slug/orders/:token` (no-store, no referrer, noindex, updates itself every 10 s). **Not built:** e-mail to
   the guest.
   **Terminal, KDS and not collected (2026-12-23).** The terminal shows new online orders on every screen (a chime made in
   the browser for each new order and every 30 s while one waits, an alert bar under the top bar) and has an Online
   orders screen: accept, reject with a reason, the pause switch (all `pos:use`, plan §8), the accepted orders to collect
   and pay at the till, and **not collected**: an accepted order with no payment is closed with a reason (`orders:void` or
   a manager's PIN, as it voids food already made): the POS order is voided with its lines on record, nothing posts as a
   sale, and the food made (today's recipes of the sent lines) is logged as waste by the waste rules (`stock_waste`
   reason `not_collected`, `wasteEntry` Dr 5100; nothing before the first count). Online tickets on the KDS show the
   guest's first name and the pickup time (`kds-online`; the KDS's own pause switch is not built, the terminal and HQ
   have it). Two accepts at once wait on the row lock: one order, the second answer is the same order.
7. **Relay locations**: `GET /relay/online-orders`, the Relay's pull, live order and printing, acknowledgement, the
   pre-paid tender so the cloud does not post twice, "paused while offline" on the storefront; drills in
   `relay-sync.test.ts` (cut the line after payment, before the pull; replay; Relay replaced).
   **Built (2026-12-23), pay at pickup.** With no online payment there is no pre-paid tender: the cloud decides, the
   Relay makes the order. The terminal on a Relay calls the same routes as in the cloud; the Relay passes the list,
   reject and pause through to signed `GET /relay/online-orders`, `POST /relay/online-orders/:id/reject` and
   `POST /relay/online-pause`. **Accept** first writes a `claiming` row in SQLite `live_online_orders` with the id the
   POS order will have, then claims it in the cloud (`POST /relay/online-orders/:id/accept {orderId}`, which sets
   `online_orders.relay_order_id`; the same claim again answers the same, so a lost answer is harmless), then makes the
   takeaway order with the checkout's lines and prices, sends it to the kitchen (tickets with the guest's first name and
   pickup time, printed like any) and emits `order.opened` / `order.sent`. A lost answer gives the tablet 503
   `CLOUD_UNREACHABLE`, and a retry or the Relay's next cloud check (`recover()`, also after a restart) finishes the
   claim with the same id: one online order is one POS order. When the order event syncs, the cloud fills
   `online_orders.order_id` (a trigger allows only that). An order past its 10 minutes is refused (409
   `ONLINE_ORDER_EXPIRED`, checked against the cloud's clock and the expiry job), so the guest's "expired" page is never
   followed by an order; a refused claim is deleted on the Relay. **Not collected** works on the Relay, offline too: the
   order is voided and `order.cancelled` carries `notCollected`; the cloud closes the online order and logs the waste
   (in a savepoint: a stock failure records a `failed` deduction issue, never quarantines the event). The sale posts at
   the till as for any Relay order. **Offline:** the storefront takes orders only while the Relay was seen in the last 2
   minutes; otherwise `orderingOpen: false`, `closedReason: 'offline'` and checkout 409 `LOCATION_OFFLINE` with a message
   naming the restaurant's phone. Drills in `relay-sync.test.ts` > "online orders at a Relay location": a lost claim
   answer and two tablets at once (one order, synced once, linked, paid once), a restart mid-accept, an order that expired
   while the line was down, the storefront closing, not collected offline with waste and no sale.
8. **Refunds, payouts and reconciliation** (online-payment parts **postponed**, §0: refunds through the processor,
   payouts, 1030 and the processor-vs-books check; online orders paid at the till are refunded at the till; online sales
   in the sales reports by channel can still be built): refunds from HQ and the terminal's closed bills through the processor,
   `onlineRefundEntry`; payouts from webhooks and balance transactions, `onlinePayoutEntry`; the hourly job's 1030
   invariant and processor-vs-books check; disputes on the attention list; online sales in the sales reports by channel.
   **Built (2026-12-23), what pay at pickup needs:** online sales in the sales reports by channel. The sales summary
   carries `byChannel` (in venue / online orders: orders, net, tax and gross after refunds, adding up to the summary's
   totals; a refund counts on the channel of its order); an order is online when an online order points at it
   (`order_id`, or `relay_order_id` for a Relay's). Rollups carry it too (one built before it is rebuilt on read). HQ
   `/reports/sales` has a "By channel" card under Payments and the CSV a channel table. Refunds of online orders are
   taken at the till like any refund (terminal Closed bills), so nothing else is left to build here. **Postponed** with
   online payments (§0): refunds through the processor and `onlineRefundEntry`, payouts and `onlinePayoutEntry`, account
   1030 and the processor-vs-books check, disputes.
9. **Hardening and launch checklist** (in progress, 2026-12-23). **Privacy (built):** status links never reach a log or an
   error report: `redactStatusLinks` (`@tably/domain` `privacy.ts`, a 43-character token in a path becomes `[redacted]`)
   in the API's log serializers (`logSerializers`: request URL, error message and stack) and the storefront's own
   production server (`apps/storefront/server/main.mjs`, replacing `react-router-serve` whose request log printed every
   address) and its `handleError`; quarantined Relay events lose guest details with their online order (above); checkout
   and the order page show `GUEST_PRIVACY_NOTICE` (the 90 days). **Status link keys (built):** links are made with the first
   of `STATUS_LINK_KEYS` (newest first, comma-separated, never `JWT_SECRET`, refused at start otherwise), so each is rotated
   alone; a link is found by its stored hash, so links already given (open orders included) keep working through any
   rotation; the older keys only let a repeated checkout answer its link (`tokenOf`; `CHECKOUT_TOO_OLD` once removed).
   **Abuse protection (built):** a human check at checkout behind `HumanCheck` (`apps/api/src/online/human-check.ts`):
   `TurnstileCheck` (Cloudflare siteverify with `TURNSTILE_SECRET_KEY`, the token and the guest's address; 5 s timeout;
   Cloudflare's own trouble is 503 `HUMAN_CHECK_UNAVAILABLE`, a refused token 403 `HUMAN_CHECK_FAILED`) and
   `FakeHumanCheck` (passes `FAKE_HUMAN_TOKEN`; development and tests). `HUMAN_CHECK` picks one (default turnstile in
   production, fake elsewhere); **in production the fake, or Turnstile without its secret, turns online checkout off**:
   the storefront says `closedReason: 'unavailable'`, quotes and checkout answer 503 `CHECKOUT_UNAVAILABLE`. A repeat of a
   checkout already placed (same idempotency key) skips the check: its token was spent. The storefront shows the widget
   when `TURNSTILE_SITE_KEY` is set (its CSP then lets `https://challenges.cloudflare.com` in for scripts and frames
   only) and asks for a fresh token after a refused checkout. Limits reviewed: kept 2 open orders per phone, 10
   checkouts per 10 min per address and storefront, 30 quotes / min, 60 status page reads / min, 120 public requests /
   min, 32 KB bodies, 50 lines of at most 50; added **6 orders per phone per location per 24 hours**
   (`MAX_ORDERS_PER_PHONE_PER_DAY`, 429 `TOO_MANY_ORDERS_FOR_PHONE`) against one number from many addresses. Drills in
   `online-orders.test.ts` > "abuse protection at checkout" (missing / wrong token, production refusals, the Turnstile
   adapter against a fake Cloudflare, one phone from many addresses, oversized and padded baskets, guessed and malformed
   status links) and `relay-sync.test.ts` (a Relay replaying an old claim with another order id). Replayed webhooks and
   wrong amounts belong to online payments (postponed, §0).
   **Audit (done 2026-12-23):** `pnpm audit` finds no high or critical issue; four moderate ones, all in build tools
   that never ship or face guests (esbuild ≤ 0.24 under `drizzle-kit` > `@esbuild-kit`, a dev-server issue; glob and
   minimatch under `workbox-build`, the terminal's service-worker build), left until those tools update. Headers and
   caching: every API answer carries `nosniff` and is `no-store` unless its route says otherwise, errors always (a global
   `onSend` hook); only the public storefront and menu are `public, max-age=60`; quotes, checkout and the status page
   are `no-store` (`online-orders.test.ts` > "headers and caching on every public route" walks the OpenAPI document, so a
   new public route must be added there). Storefront pages carry a per-page CSP nonce, so the location page is
   `private, max-age=15` (60 before phase 8) and the root `private, max-age=300` (the guest's browser only, never a shared cache), the
   status page and every quote or checkout answer `no-store`, errors `no-store`; its server adds `nosniff`, frame denial
   and (production) HSTS to static files too. HQ's signed-in answers are `private, no-store` (`requireSignIn`).
   **Load test (done):** `pnpm --filter @tably/api load:test` on its own `tably_load` database; numbers and the first
   bottleneck (the API's single thread, about 17 statements per menu answer) in `docs/load-test.md`.
   **Guest e-mail (built):** an optional address at checkout with `GUEST_EMAIL_CONSENT` (two e-mails about this order,
   no marketing, deleted after 90 days); "accepted" and "ready" (every kitchen ticket done) from `online/guest-mail.ts`,
   claimed in `online_order_mails` before sending and sent outside any transaction (a failure is recorded, never
   retried, and never touches the order); the retention job clears the address with the other guest details.
   Original list: abuse drills (spam checkout, oversized baskets, replayed webhooks, wrong amounts),
   a dependency and header audit, load test of the public menu, runbooks for key rotation and a
   processor outage, `CLAUDE.md` and README.

Slices 1-2 (selling Tably) and 3-8 (the storefront) are independent and can swap; 7 needs 6.

## 14. Questions and the answers (2026-12-22)

All seventeen are answered **as recommended**; the additions to 2, 5 and 6 are written under them.

1. **What does "subscriptions" cover?** Restaurants paying Tably for plans, or also guests subscribing to a restaurant
   (memberships, meal plans, gift cards)? **Recommendation:** restaurants paying Tably only in phase 7; guest memberships
   and gift cards are a later phase, as they need stored value (a liability in the books) and guest accounts.
2. **Which payment processor?** **Recommendation:** Stripe, for both relationships: Connect for guest payments into each
   business's own account and Billing for Tably's subscriptions. It offers hosted card fields (SAQ A), signed webhooks,
   idempotency keys and a test mode. Keep it behind a small `PaymentProcessor` interface so Square or Adyen can follow.
   **Answer:** as recommended, and: **test mode only** (the API refuses a live key: `STRIPE_SECRET_KEY` must be a
   `sk_test_` / `rk_test_` key, `STRIPE_PUBLISHABLE_KEY` a `pk_test_` one); **no secret key in the code or in git**
   (environment only; `.env.example` names the variables with empty values); **nothing outside the Stripe adapter
   depends on Stripe** (lint rule `no-restricted-imports` for `stripe` everywhere else, plus a test that scans the
   sources), so a processor for a country Stripe does not serve can be added as another adapter. What cannot be tested
   without a real Stripe test key is built and tested against the fake processor, and the keys to create are listed in
   `apps/api/README.md` > Payment processor.
3. **Which kind of connected account?** The restaurant's own full account (it signs up with the processor and sees its
   own dashboard) or one Tably onboards and manages. **Recommendation:** the restaurant's own full account: the restaurant
   is clearly the merchant of record, owns disputes and payouts, and Tably carries the least liability and support load.
4. **Does Tably take a fee per online order?** **Recommendation:** no, not in phase 7: the storefront is part of the
   plan's price. Leave the processor's platform-fee field unused, so it can be turned on later without a redesign.
5. **Plans and prices?** **Recommendation:** two plans priced per location per month: **Core** (POS, KDS, menu, reports,
   finance) and **Pro** (adds the Relay, inventory, payroll and the storefront); a 30-day trial of Pro without a card. The
   actual prices are a business decision for the owner of Tably, not for this plan.
   **Answer:** as recommended, and: **the prices are not decided.** They are settings in the global `plans` table, seeded
   with an obvious placeholder (**$999.99** per location per month, `price_is_placeholder = true`), shown in HQ as "Price
   not set". Tably's operator sets a real price with `pnpm --filter @tably/api plans:set-price <plan> <dollars>` (as the
   schema owner; it clears the placeholder flag and records who and when); the app cannot change them. **Going live is
   blocked until every plan has a real price:** the API refuses to start with `NODE_ENV=production` while any plan is a
   placeholder, and checkout refuses a placeholder price there too (409 `PRICES_NOT_SET`).
6. **What happens when a subscription is not paid?** **Recommendation:** never stop a venue mid-service. Past due: a
   banner and e-mails for 14 days; then HQ becomes read-only for changes outside the POS and the storefront is paused;
   the POS, KDS and Relay keep taking orders and payments; nothing is deleted. Cancelled: the same read-only state,
   with an export of the books available.
   **Answer:** as recommended, and while HQ is read-only **the owner can still pay the bill** (checkout, the card portal
   and invoices stay open) **and export their data** (every read stays open, including the accountant export and the
   reports' CSVs), **and staff can still clock in and out** (the clock routes stay open, on the terminal and through the
   Relay). Read-only refuses other changes from HQ sign-ins with 409 `READ_ONLY`; terminal, KDS and Relay requests are
   never refused for billing.
7. **Pickup only, or delivery too?** **Recommendation:** pickup only in phase 7. Own-driver delivery needs zones, fees
   and driver tracking; marketplace delivery (third-party apps) is an integration of its own. Both later.
8. **Pay at pickup?** **Recommendation:** no, online payment only: unpaid orders are where spam and no-shows come from,
   and the kitchen must be able to trust every ticket it gets.
   **Changed (2026-12-23, §0):** pay at pickup for now, as online card payments are postponed; staff accept each order
   before it reaches the kitchen, and checkout is limited per guest, per phone number and per slot.
9. **Guest accounts?** **Recommendation:** guest checkout only (name, phone or e-mail), a receipt by e-mail, no passwords.
   Accounts, saved cards and loyalty come with the guest-subscriptions phase.
10. **How long are guest details kept?** **Recommendation:** 90 days after collection for name, phone and e-mail (enough
    for refunds and disputes), then blanked by a daily job; amounts and lines stay for the books.
11. **How is the guest told the order is ready?** **Recommendation:** e-mail through the existing `Mailer` first, and the
    status page updating itself; SMS later, as it needs a provider, consent wording and per-message cost.
12. **Different online prices or menus?** **Recommendation:** the same menu and prices as the POS, with a per-item
    "online" flag; online-only prices later if owners ask.
13. **Limit how many orders a kitchen gets?** **Recommendation:** yes, a capacity per 15-minute slot per location (default
    10), plus the pause switch on the terminal and KDS.
14. **Tips online?** **Recommendation:** yes, off by default per storefront; when on, the terminal's presets (15 / 18 /
    20%, custom, none) apply to the amount due including tax, as on the terminal (`tipForPercent`), and tips go to 2200
    like card tips (paid through payroll, phase 6).
15. **Which bot check on checkout?** **Recommendation:** a privacy-friendly challenge that usually needs no puzzle (for
    example Cloudflare Turnstile), on checkout only, verified server-side; the menu and quotes stay open, protected by
    rate limits.
16. **Should Tably's own invoices appear in the restaurant's books?** **Recommendation:** not automatically in phase 7:
    invoices are downloadable, and the owner enters them as a bill for an expense-only supplier as they would any
    software. An automatic bill can come later.
17. **Where do storefronts live?** **Recommendation:** a Tably-run storefront domain, separate from HQ's, with one
    subdomain per business (`<slug>.<storefront domain>`) and a page per location; custom domains (the restaurant's own,
    with certificates) later.

## 15. Not in this phase

Delivery (own drivers and marketplaces), table reservations, order-ahead for dine-in and QR ordering at the table, guest
accounts, loyalty, gift cards and stored value, guest memberships, online-only menus and prices, SMS, custom domains,
Tably taking a fee per online order, more than one processor, currencies other than US dollars.
