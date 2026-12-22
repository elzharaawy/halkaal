# Stripe test checklist (phase 7 billing)

> **On hold (2026-12-23):** Stripe is switched off for now (`docs/phase-7-plan.md` §0); plans are kept by hand with
> `subscription:manual`. These steps apply again when Stripe is turned back on with `PAYMENT_PROCESSOR=stripe`.

Short steps to try Tably's subscription billing against **Stripe test mode** once you have the test keys. No real card
is charged at any point. Everything here also works with the fake processor (the default), which is what the automated
tests use; this list is for checking the real Stripe adapter by hand.

You need: the Stripe CLI (`stripe login` once), a local Tably (`pnpm db:up`), and about 30 minutes.

## 0. Set up (once)

1. In the Stripe Dashboard, with **Test mode** on, create what `apps/api/README.md` > Payment processor lists: the
   secret key, the products "Tably Core" and "Tably Pro" with a monthly per-unit test Price each, and turn on the
   Customer portal (update payment method, cancel, invoice history).
2. Start from a clean demo database, so the subscription counts 1 venue rather than the locations browser tests add:
   `pnpm db:reset`.
3. Link the prices (as the schema owner, from the repo root):
   `pnpm --filter @tably/api plans:set-price core --processor-price price_...` and the same for `pro`.
4. In a separate terminal: `stripe listen --forward-to localhost:4000/api/v1/billing/webhook`. Copy the `whsec_...` it
   prints.
5. Put the keys in your own `.env` (never in `.env.example` or git):
   `PAYMENT_PROCESSOR=stripe`, `STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_WEBHOOK_SECRET=whsec_...`,
   `HQ_URL=http://localhost:5173`. Then `pnpm dev`.
6. Sign in to HQ as `owner@harbour.test` / `tably-dev-password` and open **Settings > Plan & billing**.

**You should see:** status **Trialing**, "Trial until …", "Price not set" (prices stay placeholders until you set them;
that is expected in test mode), and "Test mode: no real card is charged".

To see the e-mails to owners, set `RESEND_API_KEY` and `MAIL_FROM`; without them each mail is written to the API's log
as "mail not sent (no RESEND_API_KEY): logged instead" with its subject, which is enough for this checklist.

## 1. Subscribe

1. Click **Change plan**, choose **Pro**, **Continue to payment**.
2. On Stripe's checkout page pay with card `4242 4242 4242 4242`, any future date, any CVC, any ZIP.
3. You are sent back to Plan & billing.

**You should see:** in the `stripe listen` terminal, `checkout.session.completed` and `customer.subscription.created`
answered `200`; in HQ the status is still **Trialing** (the trial carries over, so nothing is charged yet) with
**Manage payment card** now shown. In Stripe: a customer named after the organisation with a trialing subscription,
quantity 1.

To end the trial and take the first payment now, copy the subscription id (`sub_...`) from the Dashboard and run
`stripe subscriptions update sub_... --trial-end=now`.

**You should see:** `invoice.paid` and `customer.subscription.updated` answered `200`; after a reload HQ shows
**Active** and one **Paid** invoice under Invoices, with its PDF link.

## 2. A failed payment

1. Click **Manage payment card**. In Stripe's portal replace the card with `4000 0000 0000 0341` (it is accepted when
   saved but every charge on it fails). Return to Tably.
2. Start a new billing period now: `stripe subscriptions update sub_... --billing-cycle-anchor=now --proration-behavior=none`.

**You should see:** `invoice.payment_failed` and `customer.subscription.updated` (status `past_due`) answered `200`.
After a reload, HQ shows a yellow banner on every page: **"The last payment for Tably did not go through.** Your venues
keep working; HQ becomes read-only on <date 14 days from now> unless the bill is paid", with **Pay the bill**. Plan &
billing shows **Past due** and an **Open** invoice. The API log (or the owners' inbox) has "Your Tably payment did not go
through". HQ still saves changes during these 14 days.

## 3. The read-only state

Stripe cannot fast-forward 14 days for a customer made outside a test clock, so move the start of the missed payment
back in your local database instead (schema owner, `DATABASE_OWNER_URL` from `.env`):

```sql
UPDATE subscriptions SET past_due_since = now() - interval '15 days'
WHERE org_id = (SELECT id FROM organisations WHERE name = 'Harbour Hospitality Group');
```

Reload HQ.

**You should see:**

- A red banner on every page: **"HQ is read-only: the subscription has been past due since <date>."** with **Pay the
  bill** and **Export data**.
- Saving anything (for example a menu item's price) is refused: "HQ is read-only until the subscription is paid" (409
  `READ_ONLY`).
- Still working: **Manage payment card** and **Pay the bill**, **Export data** (opens Finance > Month end, where the
  exports download), reports and every other page for reading.
- Still working on the venue side: on the terminal (`http://localhost:5175/terminal/`) Marco Rossi (PIN `1234`) can take
  an order, take a payment and **clock in and out**; the kitchen display keeps showing tickets.

## 4. Pay to restore access

1. Click **Pay the bill** > **Manage payment card**. In the portal replace the card with `4242 4242 4242 4242` and
   return to Tably.
2. Pay the open invoice: in the Dashboard open it and choose **Charge customer**, or run `stripe invoices pay in_...`
   (the id is in Plan & billing's invoice list, or `stripe invoices list --customer cus_...`).

**You should see:** `invoice.paid` and `customer.subscription.updated` (status `active`) answered `200`. After a reload
the banner is gone, Plan & billing shows **Active**, the invoice shows **Paid**, and HQ saves changes again.

## 5. Cancel

1. Click **Manage payment card** and, in the portal, **Cancel plan**. Return to Tably.

**You should see:** `customer.subscription.updated` answered `200`; Plan & billing still shows **Active** with "Ends
<end of the period>": access continues until then, and nothing else changes.

2. To see the end without waiting, cancel it at once: `stripe subscriptions cancel sub_...`.

**You should see:** `customer.subscription.deleted` answered `200`. After a reload Plan & billing shows **Cancelled**,
the red banner says **"HQ is read-only: the subscription has ended."**, and the owners get "Your Tably subscription has ended"
(or its log line). The terminal and kitchen display still work, staff can still clock in and out, and **Change
plan** starts a new subscription (back to step 1).

## If something looks wrong

- A webhook answered `400` in `stripe listen`: the `STRIPE_WEBHOOK_SECRET` is not the one `stripe listen` printed, or
  the API was not restarted after changing it.
- HQ did not change after a payment: webhooks are the only thing that changes a subscription. Check that `stripe
listen` is running and the event was answered `200`, then reload.
- Replaying an event (`stripe events resend evt_...`) is harmless: each event id is applied once, and an older event
  never moves the subscription backwards.
- To start over: `pnpm db:reset`, re-link the prices (step 0.3), and cancel old test subscriptions in the Dashboard.
