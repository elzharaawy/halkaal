# Launch checklist (the launch gate)

What stands between this branch and the first paying venue with online ordering (pay at pickup). Checked 2026-12-23,
end of phase 7 slice 9. Three lists: **done** (built and tested here), **needs the owner** (decisions, accounts, money
or access only the owner can give; nothing here can be done from the code), and **postponed** (agreed to come later).
Nothing is deployed and nothing is merged: `phase-1` is the branch.

## Done

**Product**

- Restaurant POS: menu, orders, kitchen display, payments with tips and splits, voids and refunds with manager approval,
  blind cash-up, X / Z reports (phase 1).
- Offline Relay: pairing, signed requests, HTTPS on the LAN, event sync with quarantine, printing, Windows service,
  automatic updates with rollout (phase 2, `docs/relay-plan.md`).
- Inventory and purchasing (phase 4); reports and finance with month-end locks (phase 5); staff, timesheets, rota, leave
  and payroll export (phase 6).
- Storefront and pay-at-pickup online orders, at cloud and Relay locations; sales by channel (phase 7 slices 1-4, 6-8).
- Plans with placeholder prices: production refuses to start until real prices are set (`plans:set-price`).
  Subscriptions are kept by hand (`subscription:manual`) with no payment processor (`PAYMENT_PROCESSOR=none`).

**Slice 9 hardening**

- **Privacy.** Status links never reach a log or error report (`redactStatusLinks` in the API and in the storefront's
  own server). Guest details, e-mail included, are cleared after 90 days, also from quarantined Relay events, which
  still replay with the same amounts. Checkout and the order page show the 90-day notice.
- **Status link keys.** `STATUS_LINK_KEYS` is separate from `JWT_SECRET`, so each can be rotated alone, and links for
  open orders survive a rotation.
- **Abuse protection.**
  - Cloudflare Turnstile at checkout, behind the `HumanCheck` interface, with a fake for tests.
  - Production refuses online checkout with the fake or without keys.
  - Limits: 10 checkouts per 10 minutes per address and storefront; 2 open orders and 6 a day per phone and location;
    32 KB bodies; 50 lines of at most 50 each.
  - Abuse tests for each of these, plus a Relay replaying an old claim.
- **Audit.** `pnpm audit` finds no high or critical issue. Every public route's headers and caching are checked by a
  test: only the public menu and storefront are cacheable, and no guest-specific answer is (storefront pages `private`,
  status page / quotes / checkout `no-store`). All signed-in API answers are `no-store`, as are HQ's.
- **Load test** (`docs/load-test.md`): 443 / 263 / 134 requests per second for storefront / menu / quote on one API
  process with no errors. The first bottleneck is the API's single thread, spent on about 17 statements per menu
  answer.
- **Guest e-mail**: an optional address with consent wording, and "accepted" and "ready" mails. They are claimed before
  sending and sent outside any transaction, so a mail failure never touches an order. The address is cleared after 90
  days.
- **Runbooks**: `docs/runbooks/backup-restore.md`, `key-rotation.md` and `online-ordering.md`.
- **Restore drill**: `pnpm --filter @tably/api restore:drill` restores a backup into its own database and checks it.
  It passed on 2026-12-23, after fixing the e2e purge, whose orphaned rows made the dev database unrestorable.

**Engineering**

- Tenant isolation by forced RLS on every tenant table (a test keeps the list in step with the migrations).
- A sweep test (`apps/api/test/scope-sweep.test.ts`) calls every documented route that names a business or a
  location with another organisation's ids, as a manager of another location, and as a member without permissions.
- Production refuses the secrets written in git (`.env.example`, dev, test, CI): the API for `JWT_SECRET` and
  status link keys, HQ for `SESSION_SECRET`.
- A balanced, immutable double-entry ledger with property tests.
- CI runs lint, typecheck, unit and integration tests, build, and the Playwright suite against a freshly seeded
  database on every push. No secrets are in git (keys come from the environment; `.env` is ignored).

## Needs the owner

1. **Hosting and deployment** (a private test copy first: `docs/staging-steps.md`, ready since 2026-12-25).
   - Choose where the API, HQ and storefront run, with Postgres 18 (managed, point-in-time recovery, backups kept 30+
     days in another region) and Redis.
   - Choose who deploys, and how a release is rolled back.
   - Merge `phase-1` into `main` when you are ready (not done here, as asked).
2. **Production secrets**, set in the host's secret store, never in git:
   - `JWT_SECRET`, `STATUS_LINK_KEYS` (a different value), `SESSION_SECRET` (HQ), each made new (for example
     `openssl rand -base64 48`): production refuses the values from `.env.example`;
   - the database passwords for `tably_owner` and `tably_app`;
   - `RELAY_CA_CERT` / `RELAY_CA_KEY` (`pnpm --filter @tably/api relay:ca <domain>`) and `RELAY_DOMAIN`;
   - the Relay release signing key (`RELAY_RELEASE_KEY`).
3. **Domains and URLs.**
   - The storefront's domain (`STOREFRONT_URL`; e-mails link to it), `HQ_URL`, `API_PUBLIC_URL` and `CORS_ORIGINS`.
   - `TRUST_PROXY` set to the load balancer and the storefront servers, so the per-guest limits count guests. HQ and the
     storefront need it too: without it they refuse every form behind an HTTPS proxy.
   - TLS certificates for all of them.
4. **Cloudflare Turnstile**: an account and a widget for the storefront's domain. `TURNSTILE_SITE_KEY` goes to the
   storefront, `TURNSTILE_SECRET_KEY` to the API. **Without them, production keeps online checkout off.**
5. **E-mail**: a Resend account with a verified sending domain, `RESEND_API_KEY` and `MAIL_FROM`. Without them,
   production sends no guest e-mails and no scheduled reports (it only logs a masked address).
6. **Plan prices**: decide them and run `pnpm --filter @tably/api plans:set-price core|pro <dollars>`. The API refuses to
   start in production while a placeholder ($999.99) is left. Also choose `BILLING_CONTACT`, shown while billing is
   manual.
7. **Legal text**, reviewed by counsel:
   - the guest privacy notice and e-mail consent wording (`GUEST_PRIVACY_NOTICE`, `GUEST_EMAIL_CONSENT`), the 90-day
     retention, and a privacy policy and terms linked from the storefront;
   - the restaurant terms and a data processing agreement;
   - sales tax set up per venue (each restaurant confirms its rates).
8. **Backups in operation**: switch on the provider's backups, name who runs the monthly restore drill
   (`docs/runbooks/backup-restore.md`) and who is called for a restore.
9. **Monitoring**: error tracking, uptime checks on `/api/v1/health`, alerts for failed queue jobs and for quarantined
   Relay events, and log retention (logs hold no status links, but do hold IP addresses).
10. **Scale decision** (`docs/load-test.md`): put a CDN in front of the public menu and storefront (already `public,
max-age=60`), and run one API process per core. Neither is needed for the first venues.
11. **Relay at a real venue**:
    - a Windows code-signing certificate for the installer (`RELAY_SIGNTOOL_ARGS`);
    - a pilot venue to test real ESC/POS printers (logo, cut, paper sensor, 58 and 80 mm paper), the venue network (docs/venue-network.md) and tablets trusting the
      CA (docs/tablet-certificates.md).
12. **Payroll**: a Gusto export template, if Gusto is wanted (export answers 409 `NEEDS_TEMPLATE` until then).
13. **Dependency advisories**: accept the four moderate `pnpm audit` findings, which are in build tools only (esbuild
    under drizzle-kit; glob / minimatch under workbox-build), or wait for those tools to update.
14. **Your local dev database** holds 18 orphaned order lines from old e2e runs, so a backup of it will not restore.
    `pnpm db:reset` clears them (it wipes the dev data). Nothing else is affected.

## Publishing an update: the order

**The database first, then the new API.** A new API on a database that was not updated cannot save what a Relay sends, so it sets those events
aside. That happened on the local copy on 2026-12-31: 26 kitchen taps, all sent again on 2027-01-01. On a live system a payment could be set aside
the same way, and the sale would be missing from the books until somebody replays it.

1. Make a backup (`docs/runbooks/backup-restore.md`).
2. Stop the API, or start no new one yet. Venues go on: a Relay keeps its events and sends them when the API is back.
3. Update the database: `pnpm db:migrate`. Go on only when it ended without an error.
4. Start the new API, then HQ and the storefront.
5. Look at HQ > Devices > Relay sync: nothing new may be set aside. If something is, find out why first, then replay it, the oldest first.
6. Only now release a new Relay: an older API does not know its new events and sets them aside too.

A host that publishes by itself must run step 3 before step 4, and must not start the new API when step 3 fails. The private test copy does
it in this order already (`./tably update`).

## Postponed

- **Online card payments and Stripe** (phase 7 §0, since 2026-12-23): slice 5, processor refunds and payouts, account
  1030, disputes, and the drills for replayed webhooks and wrong amounts. The adapter and the `PaymentProcessor`
  interface stay, switched off.
- A per-business storefront subdomain (§14.17); pages live at `<storefront>/<slug>` for now.
- Raising the public routes' throughput: an in-process cache of the public menu, and fewer statements per menu load
  (`docs/load-test.md`).
- Retrying failed guest e-mails; showing "ready" on the guest's status page.
- The stock-out list in the Relay snapshot (phase 4); several drawers per location and HQ shift history (phase 1).
- House accounts and mobile credit.
- What phases 5 and 6 left out (`docs/phase-5-plan.md` §13, each slice's "Not built" in `docs/phase-6-plan.md`), and
  what is still open for the Relay (`docs/relay-plan.md` §10).
