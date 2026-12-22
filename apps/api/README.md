# @tably/api

The cloud API (Fastify, Postgres, Redis). Commands, conventions and the architecture are in the root `README.md` and
`CLAUDE.md`; this file covers what needs keys from outside.

## Payment processor

**For now (phase 7 plan §0) Tably takes no card payments.** Production runs with `PAYMENT_PROCESSOR=none` (its default):
the billing routes answer 409 `NO_PAYMENT_PROCESSOR`, there is no webhook, and HQ hides Change plan, Manage payment card
and invoices and shows `BILLING_CONTACT` ("contact us to pay"). Tably's operator keeps each organisation's plan by hand,
as the schema owner (`DATABASE_OWNER_URL`), with a dry run first:

```bash
pnpm --filter @tably/api subscription:manual <org id or slug> activate --plan pro --until 2027-01-31 --by "Your Name" --reason "Paid by bank transfer, invoice 12"
pnpm --filter @tably/api subscription:manual <org> extend --until 2027-02-28 --by "Your Name" --reason "February paid" --yes
pnpm --filter @tably/api subscription:manual <org> cancel --by "Your Name" --reason "Asked to cancel" --yes
```

Without `--yes` it prints the subscription before and after and changes nothing. Applied changes are written to
`subscription_changes` (insert-only: before, after, the name given, the OS account, the reason, the time). A plan kept by
hand is `active` until its paid-until date, then past due from then (14 days of grace, then read-only) until extended.
The Stripe adapter and the fake below stay in the code, switched off in production.

Tably's own subscriptions are billed through a `PaymentProcessor` (`src/billing/processor.ts`). Development, the tests
and e2e use the **fake processor** (`PAYMENT_PROCESSOR=fake`, the default): it lives in the API's memory, serves its own
hosted checkout and portal pages under `/api/v1/fake-processor/` (marked "Test mode") and signs its webhooks. Nothing
needs a Stripe key to build or test.

Stripe runs in **test mode only** this phase. The API refuses a live key, and keys come from the environment only:
never put one in code, in `.env.example` or in git. Only `src/billing/stripe.ts` knows Stripe (a lint rule and a test
keep it so); `src/billing/processors.ts` picks it.

### The keys to create (Stripe Dashboard, with **Test mode** on)

| What                                                                                                                                                                                                                                                                                                                                                                              | Where in Stripe                      | Environment variable                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Secret key `sk_test_...` (or a restricted key `rk_test_...` with write access to Customers, Checkout Sessions and Customer portal, read access to Subscriptions and Invoices)                                                                                                                                                                                                     | Developers > API keys                | `STRIPE_SECRET_KEY`                                                                                          |
| Webhook signing secret `whsec_...` for an endpoint `https://<API host>/api/v1/billing/webhook` sending `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`. Locally, `stripe listen --forward-to localhost:4000/api/v1/billing/webhook` prints one instead. | Developers > Webhooks                | `STRIPE_WEBHOOK_SECRET`                                                                                      |
| A test Price for each plan: products "Tably Core" and "Tably Pro", recurring monthly, per unit (one unit = one venue location)                                                                                                                                                                                                                                                    | Product catalogue                    | none: link each with `pnpm --filter @tably/api plans:set-price core --processor-price price_...` (and `pro`) |
| The Customer portal turned on in test mode (allow updating the payment method, cancelling and the invoice history)                                                                                                                                                                                                                                                                | Settings > Billing > Customer portal | none                                                                                                         |
| Publishable key `pk_test_...` (not used yet: the storefront's card fields, phase 7 slice 5)                                                                                                                                                                                                                                                                                       | Developers > API keys                | `STRIPE_PUBLISHABLE_KEY`                                                                                     |

Then set `PAYMENT_PROCESSOR=stripe` and restart the API (step by step, with what to expect: `docs/stripe-test-checklist.md`). `HQ_URL` must be the HQ address the owner's browser uses:
Stripe sends them back to `<HQ_URL>/settings/plan`.

Plan **prices** are separate from Stripe's prices and still placeholders ($999.99, "Price not set"). Linking a price id
keeps the placeholder. Once prices are decided, set each with `plans:set-price <plan> <dollars>` and make the Stripe
Price the same amount. With `NODE_ENV=production` the API will not start while any plan has its placeholder price.
