# Staging plan: a private test copy online

**2026-12-25: option A was chosen and everything in §9 is built.** Your steps: `docs/staging-steps.md`. How it works:
`docs/runbooks/staging.md`. Nothing has been bought or deployed.

Written 2026-12-24 for the owner. This is a plan: nothing here has been created, bought or deployed.

**In one paragraph.** Rent one small server from DigitalOcean, run the whole of Tably on it with Docker Compose, and put
Cloudflare Access in front so only e-mail addresses you list can open it. It holds demo data only. It costs about **$30 a
month**, and the server can be deleted at any time.

## 1. What has to run

| Part                         | How it runs                                    | Notes                                                                         |
| ---------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| API                          | Node, `apps/api`                               | One process; also runs the queue jobs                                         |
| HQ                           | Node, `apps/hq`                                | Talks to the API from the server; the browser never holds an API token        |
| Storefront                   | Node, `apps/storefront/server/main.mjs`        | Same                                                                          |
| Terminal and kitchen display | Static files at `/terminal/` and `/kds/`       | They call `/api` on their own address, so files and API must share a hostname |
| Postgres **18**              | Database                                       | 18 is required (`uuidv7()`). Needs two roles: `tably_owner` and `tably_app`   |
| Redis                        | Queues                                         | Holds nothing that cannot be rebuilt                                          |
| Relay                        | **Not in the cloud**: on a Windows PC of yours | Optional, for testing offline work against the test copy                      |

About 4 GB of memory should be comfortable for a few testers (an estimate, not measured on a server).

## 2. Hosting options and what they cost

US dollars a month before tax, looked up on 2026-12-24. Prices change: check the linked page before paying.

| Option                          | What you would rent                                                                                                                 | About per month                      | For                                                              | Against                                                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **A. DigitalOcean, one server** | 4 GB / 2 vCPU / 80 GB server [$24][do], weekly backups [+20%][dob] = $4.80 (daily: +30% = $7.20)                                    | **$28.80** ($31.20 with daily)       | Fixed price; US regions; everything in one place; easy to delete | We keep the server updated ourselves; if it stops, all of it stops (fine for a test copy)                 |
| B. Hetzner, one server          | CX33, 4 vCPU / 8 GB, [about €8.49 + €0.50 for an IPv4 address][hz]; backups are normally +20%                                       | about €11                            | Cheapest, more memory                                            | Reported as often sold out; prices are from third-party pages; the next size up is about €35              |
| C. Render, managed              | API [$25][render] (2 GB), HQ $7, storefront $7, Postgres 1 GB $19 (+ $0.30 per GB of disk), Redis-type store $10, static files free | about $68 on the free Hobby plan     | No server to look after; deploys from GitHub                     | Over twice the price; Postgres 18 to be confirmed; terminal and `/api` need rewrite rules to share a host |
| D. Railway, by usage            | [$10 per GB of memory, $20 per vCPU, $0.15 per GB of disk][railway]; the $5 plan includes $5 of it                                  | about $30 to $35 (at 2.5 GB, ¼ vCPU) | Simple; pay for what runs                                        | The bill moves with use; database backups are more our own job                                            |
| E. A plus a managed database    | Option A and managed Postgres from [$15][dopg] (1 GB, one node)                                                                     | about $44                            | Closest to what production should be                             | Not needed for demo data; Postgres 18 there to be confirmed                                               |

On top of any of these:

- **Domain**: about [$10.46 a year][dom] for a `.com` at Cloudflare (third-party figure). If you already own a domain on
  Cloudflare, a subdomain of it costs nothing.
- **Cloudflare Tunnel and Access**: [free up to 50 people][cfzt].
- **Cloudflare R2** for the second copy of backups: [10 GB free][r2]; the demo database is far smaller.
- **Turnstile and Resend**: optional, see §5 and §8.

### Recommendation: option A

One DigitalOcean server of 4 GB in New York with weekly backups, Cloudflare Tunnel and Access in front, and a nightly
database dump to R2: **about $29 a month plus about $10 a year for a domain.** It has a fixed price from official pages, runs
the same Postgres 18 and Redis images as development and CI, and can be thrown away at any time. Hetzner is cheaper if its
CX33 is in stock when you order.

This is a choice for the **test copy only**. Production should have a managed database with point-in-time recovery
(`docs/launch-checklist.md`, `docs/runbooks/backup-restore.md`).

## 3. How it fits together

```
You and your testers ──► Cloudflare: HTTPS, then Access ("is this e-mail on the list?")
                              │ tunnel (the server connects out; no open web ports)
                              ▼
one server:  hq-staging.<domain>    ──► HQ ──────────► API ──► Postgres 18, Redis
             shop-staging.<domain>  ──► storefront ──► API
             pos-staging.<domain>   ──► Caddy: /terminal/ and /kds/ (files), /api ──► API
```

- **HTTPS** is Cloudflare's: certificates are made and renewed for you.
- The server opens **no web ports to the internet**. Only SSH stays open, with a key.
- Postgres and Redis are reachable only inside Docker.

## 4. Database and backups

- `postgres:18-alpine` with its data on a named volume. `tably_owner` runs migrations; the API uses `tably_app`, which
  cannot bypass row-level security. **`infra/postgres/init.sql` gives `tably_app` the password `tably_app`: change it when
  the server is set up.**
- **Two backups**: DigitalOcean's weekly copy of the whole server (kept four weeks), and a nightly `pg_dump` to R2, kept 14
  days.
- **Prove it once**: restore a dump into an empty database and run the checks in `docs/runbooks/backup-restore.md`.
- **Updating**: dump first, then migrate, then start the new version. Migrations only go forward, so going back means the
  previous images **and** that dump. With demo data, seeding again is always an option too.

## 5. Settings and secrets

They live in one file on the server, readable by root only, and in your password manager. **Never in git: the repository
is public.** All are made new; none is shared with production later.

| Setting                                                      | Value                                                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`, `STATUS_LINK_KEYS`, `SESSION_SECRET`           | Three different ones, each from `openssl rand -base64 48`. The apps refuse the ones in `.env.example` |
| Passwords of `tably_owner` and `tably_app`                   | Made new                                                                                              |
| `NODE_ENV`                                                   | `production`, so the test copy behaves like the real thing                                            |
| `HQ_URL`, `STOREFRONT_URL`, `API_PUBLIC_URL`, `CORS_ORIGINS` | The three addresses above                                                                             |
| `TRUST_PROXY`                                                | Docker's internal network only                                                                        |
| `PAYMENT_PROCESSOR`                                          | `none` (no Stripe)                                                                                    |
| `RESEND_API_KEY`                                             | Leave it out: **no e-mail can leave the test copy**, it is only logged                                |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`                 | Needed only to test **online checkout**: production mode keeps it off without them                    |
| `RELAY_DOMAIN`, `RELAY_CA_CERT`, `RELAY_CA_KEY`              | Only for testing a Relay: a CA of its own, never the production one                                   |

In production mode the API also refuses to start while plan prices are placeholders, so a made-up test price is set once
with `plans:set-price`.

## 6. Keeping it private

1. **Cloudflare Access on all three addresses**, set to refuse everybody except the e-mail addresses you list. A visitor
   signs in at Cloudflare ([for example with a code sent by e-mail][access]) before Tably is reached at all.
2. **Tably's own sign-in** behind it, with new passwords.
3. **No other way in**: no open web ports, so knowing the server's address does not get round Access.
4. **Not in search engines**: Access keeps them out; an `X-Robots-Tag: noindex` header is a second guard.
5. **Tablets and phones**: each tester signs in once per device. Give the POS address a long session (for example a month):
   when it ends, the app's calls fail until the page is opened and signed in again.

**A Relay cannot type an e-mail code.** It sends a Cloudflare **service token** instead (from Relay 0.1.7): a key of its own that
opens only `pos-staging.<domain>/api/v1/relay` and `/api/v1/health`. Nothing is opened to anybody without it, so the "bypass"
rule this plan first suggested is not needed. Start without a Relay; `docs/staging-steps.md` part B adds one.

## 7. Demo data only

- Filled with `pnpm db:seed` (Harbour Hospitality Group, Nonna's Kitchen, demo menu, stock and staff). On the test
  copy it also adds pictures and made-up plan prices.
- The seed's known logins are in the public repository. `./tably settings` makes new ones, PINs included, and the seed refuses
  the known ones there.
- **Never** copy in a real venue's data, real guests, staff, wages or card approval codes. Testers place online orders with
  made-up names and a `555-01xx` phone number.
- Call the business "Nonna's Kitchen (TEST)", so a screenshot or receipt cannot be mistaken.
- Wipe and seed again whenever it gets messy.

## 8. What you must do yourself

These need your name, card or decision:

1. **Agree to option A** (or choose another) and the monthly cost.
2. **Create a DigitalOcean account**, add a card, switch on two-step sign-in and set a billing alert (say $40).
3. **Create a Cloudflare account**, switch on two-step sign-in, and choose and buy a domain, or move one there.
4. **Turn on Cloudflare Zero Trust (Free)** and decide which e-mail addresses are allowed in.
5. **Create the server**: Ubuntu LTS, 4 GB / 2 vCPU, New York, weekly backups on, with your SSH key.
6. **Make and keep the secrets**: in your password manager and on the server, never in a chat or in git.
7. **Optional**: a Turnstile widget, if online checkout should be tested.
8. **Say "deploy"** when you want it done.

## 9. What had to be built first

All built on 2026-12-25:

1. Dockerfiles for the API, HQ and storefront, and one for the static apps with Caddy.
2. `infra/staging/`: the Compose file, Caddy settings, an example settings file without secrets, and scripts to back up,
   restore, update, and wipe and seed again.
3. Seed PINs taken from settings, so 1234 and 4321 never exist on the server.
4. A GitHub Actions job that builds the images; the server only downloads them. It can build from `phase-1`, so nothing has
   to be merged.
5. `docs/runbooks/staging.md`, and a check after each update: the health address, HQ sign-in, a sale from order to receipt,
   and a private browser window that must stop at the Access page.

## 10. Not confirmed

- The terminal behind Access: it installs, works, and works again after the sign-in ran out, with a **pretend** Access in
  Chromium (2026-12-25). Still to try first: the real Cloudflare, a real Android tablet and an iPad.
- Memory on the 4 GB server, and `prepare-server.sh` on a real DigitalOcean server.
- Hetzner's stock and price on the day, and Postgres 18 on Render and on DigitalOcean's managed database.
- The exact `.com` price on the day you buy.

## Sources

[DigitalOcean servers][do] · [DigitalOcean backups][dob] · [DigitalOcean Postgres][dopg] · [Render][render] ·
[Railway][railway] · [Hetzner, third party][hz] · [Cloudflare Zero Trust][cfzt] · [Cloudflare Access policies][access] ·
[Cloudflare R2][r2] · [.com price, third party][dom]

[do]: https://www.digitalocean.com/pricing/droplets
[dob]: https://docs.digitalocean.com/products/backups/details/pricing/
[dopg]: https://docs.digitalocean.com/products/databases/postgresql/details/pricing/
[render]: https://render.com/pricing.md
[railway]: https://docs.railway.com/pricing/plans
[hz]: https://trackvps.com/hetzner-cloud-pricing
[cfzt]: https://www.cloudflare.com/plans/sase-zero-trust.md
[access]: https://developers.cloudflare.com/cloudflare-one/access-controls/policies/
[r2]: https://developers.cloudflare.com/r2/pricing/
[dom]: https://www.whtop.com/plans/cloudflare.com/135912
