# Runbook: the private test copy

One DigitalOcean server with everything on it, demo data only, behind Cloudflare Access. The owner's steps are in
`docs/staging-steps.md`; why it is built this way is in `docs/staging-plan.md`. Files: `infra/staging/`.

## What runs

```
visitor ─► Cloudflare: HTTPS, Access (e-mail code) ─► tunnel ─► web (Caddy) ─┬─ hq-staging    ─► hq ─────────┐
                                                                             ├─ shop-staging  ─► storefront ─┤
                                                                             └─ pos-staging   ─► /terminal/, /kds/, /api ─► api ─► postgres, redis
                                                            backup (nightly) ─► encrypted ─► this server and R2
```

- The server publishes **no port** but SSH. `cloudflared` connects out.
- `postgres` and `redis` are on an internal network that `web`, `hq` and `storefront` are not on.
- Everything runs with `NODE_ENV=production`: public secrets, the fake human check and placeholder prices are refused.
- Settings: `infra/staging/.env` on the server, mode 600, made by `./tably settings`. Never in git.

## Three locks

1. **Cloudflare Access** on all three addresses: allowed e-mail addresses only.
2. **The tunnel** checks Access's signed token again ("Protect with Access").
3. **Caddy** answers 403 to anything without Access's header. This one is a safety net: it closes the copy when somebody
   removes Access by mistake. It does not check that the header is genuine; lock 2 does.

Then comes Tably's own sign-in. `./tably check` asks for all three addresses from outside like a stranger and says
`NOT PRIVATE` when one answers.

## How each caller gets through

| Caller                                         | How                                                                                                                                                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser: HQ, storefront                        | E-mail code, then a cookie for that address. Their servers call the API inside Docker, never through Cloudflare                                                                                                 |
| Till and kitchen screen, straight to the cloud | The page and `/api` share `pos-staging`, so the same cookie goes with every call. The web app manifest is asked for with cookies too (`useCredentials`)                                                         |
| The same, when the sign-in ran out             | Calls fail ("Cannot reach the server"). The page itself comes from the tablet's own copy, so a reload never meets the sign-in page. Opening `https://pos-staging.…/` does: it is outside what the app keeps     |
| Relay                                          | A Cloudflare **service token** (`RELAY_ACCESS_CLIENT_ID` / `_SECRET` in its `.env`, Relay 0.1.7+), let through by a Service Auth rule for `/api/v1/relay` and `/api/v1/health` only. No "Bypass" rule is needed |
| Tablets on a Relay                             | They talk to the Relay on the venue's own network and never reach Cloudflare                                                                                                                                    |

A Relay never follows a redirect (its headers hold its credential) and reports `NOT_TABLY` when a sign-in page answers. It
then works offline and **keeps its pairing**: only Tably's own `RELAY_UNAUTHORIZED` makes it forget that.

Tested on 2026-12-25 with a pretend Access in front (Chromium): signing in, installing the till, an ended session and signing
in again. **Not tested yet: the real Cloudflare, a real tablet, iPads, and a real Relay through a service token.** Try those
first.

## Demo data

`./tably setup` and `./tably wipe` run the seed with `TABLY_STAGING=true`. In that mode it:

- refuses every password, PIN and token that is written in git;
- never prints one;
- refuses a database that holds another organisation;
- calls the business "Nonna's Kitchen (TEST)";
- adds four menu pictures and a receipt logo;
- sets made-up plan prices, and Pro for two years.

`./tably check` makes one small takeaway sale each time ("Check of the test copy"). When a PIN or password was changed in HQ,
or a Relay runs the venue, it leaves that part out and says so.

## Backups

Every night at 08:30 UTC (`BACKUP_AT`), before every update, and with `./tably backup`:

1. `pg_dump` and a list of what is in the database, both from one moment, while people go on working.
2. The dump is restored into a throw-away database and compared: every row of every table (pictures and logos are rows in
   `photos`), row-level security, triggers, functions, constraints, indexes and the app's rights. It also checks that every
   journal entry balances and that `tably_app` sees nothing without an organisation.
3. It is encrypted with `age`. The server has only the public half of the key, so it cannot open its own backups.
4. It is copied to R2 and read back. Copies on the server go after 14 days; those in R2 by the bucket's lifecycle rule.

A backup that fails any of this is not kept. The `backup` container turns **unhealthy** when the last good one is over 26 hours
old: `./tably check` shows it. Nobody is alerted by itself, so look once in a while.

- `./tably restore-test [name]` opens a backup with the key, restores it next to the test copy and compares it.
- `./tably restore [name]` does the same, then changes over. The data from before is kept as `tably_before_<time>` until the
  next wipe. A backup that is no longer on the server is fetched from R2.

**The server is gone:** follow the owner's steps 6 to 9 for a new one, but give it the **old** public half with
`./tably set BACKUP_PUBLIC_KEY`, then `./tably restore`. The old backup key opens it. Logins are then those of the backup, not those of `./tably logins`.

## Updating

1. Push a tag from the commit to deploy: `git tag staging-2026-12-30 && git push origin staging-2026-12-30`. The workflow
   **Staging images** builds that commit and puts the images in GitHub's registry. It deploys nothing. (A tag, because GitHub
   shows a "Run" button only for workflows on `main`.)
2. On the server: `git -C /opt/tably pull`, then `./tably update`. It makes a backup, downloads the images of exactly the
   commit in the folder, migrates, starts and checks. The folder must be on the commit that was tagged. The database always
   comes before the new API, else a Relay's events are set aside (`docs/launch-checklist.md`, "Publishing an update").
3. Without GitHub: `./tably update --build`.

**Going back:** `git checkout <the previous commit>`, `./tably update`, then `./tably restore <the backup made before the
update>`. Migrations only go forward, so the older version needs the older data.

## When something fails

| You see                                        | Do                                                                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `NOT PRIVATE`                                  | `./tably stop`, then check the Access application covers that address and the policy includes only e-mail addresses           |
| "Cloudflare Access is not in front of it" page | Same: the request came without Access. Tably itself stayed closed                                                             |
| Cloudflare error 1033 or 502                   | `./tably logs tunnel`: is `TUNNEL_TOKEN` right, and is the route's service `http://web:8080`?                                 |
| `GitHub has no images for …`                   | The tag was not pushed, the workflow is still running, the package is private, or the folder is on another commit             |
| A program is unhealthy                         | `./tably logs api` (or `hq`, `storefront`, `web`, `backup`)                                                                   |
| HQ or the shop answers 400 to every form       | It does not believe the proxy: `TRUST_PROXY` must cover the `web` network (`compose.yml` sets it)                             |
| Relay console: "Something in front of …"       | The service token is wrong, expired or not in the Service Auth rule. Nothing is lost: it sends its queue once the token works |
| Relay calls refused with a challenge page      | Bot protection may stop a program: switch it off for this domain, or add a rule for `/api/v1/relay`                           |

## Rehearsing it

`bash infra/staging/test.sh` runs all of the above on your own PC (Docker needed, about four minutes) in a Compose project of
its own: setup, the check, known logins refused, backup, damaged copies noticed, restore after the pictures and the local
backups are deleted, another key refused, update, wipe, and no secret in the logs. CI runs it too.
