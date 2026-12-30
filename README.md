# Tably

Multi-tenant SaaS for restaurants, cafes and bars: an offline-capable POS with a double-entry ledger
(US dollars, sales tax added on top of prices). Phase 0 was the foundation (monorepo, tenancy with row-level
security, auth, the ledger engine, the design system); phase 1 builds the online POS on top of it: HQ, menu, floor plan
and orders, kitchen display, payments.

See [CLAUDE.md](CLAUDE.md) for architecture, conventions and a folder map.

## Prerequisites

- **Node.js 22.18+** (24 LTS recommended; see `.nvmrc`)
- **pnpm 12** (`npm install -g pnpm`)
- **Docker** (for Postgres 18 and Redis)

## Setup

```bash
pnpm install
cp .env.example .env      # local-development values only
pnpm db:up                # starts Postgres (localhost:5433) and Redis (localhost:6380)
pnpm db:migrate           # creates the schema, RLS policies and ledger guards
pnpm db:seed              # Harbour Hospitality Group > Nonna's Kitchen > Camden High St
pnpm dev                  # starts every app
```

Ports 5433 and 6380 are used on the host so Tably doesn't clash with a Postgres or Redis you may already run.

| App        | URL                                 |
| ---------- | ----------------------------------- |
| API + docs | http://localhost:4000/api/v1/docs   |
| API health | http://localhost:4000/api/v1/health |
| HQ         | http://localhost:5173               |
| Storefront | http://localhost:5174               |
| Terminal   | http://localhost:5175/terminal/     |
| KDS        | http://localhost:5176/kds/          |
| Relay      | http://localhost:4100/health        |

Seed logins (development only):

- HQ owner: `owner@harbour.test` / `tably-dev-password` (set `SEED_OWNER_PASSWORD` in `.env` to change it)
- Staff PIN: Marco Rossi, `1234`, on the terminal registered with device token `dev-terminal-token`
- Kitchen display: device token `dev-kds-token` (the KDS dev server uses it automatically)

Try the API:

```bash
curl -X POST localhost:4000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"owner@harbour.test","password":"tably-dev-password"}'
```

Sign in to HQ at http://localhost:5173 with the owner login, then add locations and staff, and pair a device
from **Devices** (it shows a one-time code to enter on a terminal or kitchen display).

## Everyday commands

```bash
pnpm build        # build everything
pnpm lint         # ESLint
pnpm typecheck    # tsc across all packages
pnpm test         # Vitest (API tests need `pnpm db:up`)
pnpm test:e2e     # Playwright against the real API + HQ (needs db:up, db:migrate, db:seed;
                  # first time: pnpm --filter @tably/hq exec playwright install chromium)
pnpm test:e2e:fresh  # the same tests like CI: own freshly seeded database (run before every push)
pnpm format       # Prettier
pnpm db:reset     # wipe the dev database, migrate and re-seed
```

### Browser tests like CI: `pnpm test:e2e:fresh`

CI runs the browser tests on a database made from nothing: migrated, seeded, no journal entries, one venue. A dev
database that has been used for a while hides failures that only show there (a test that needs a second location, or
data left by an earlier run). `pnpm test:e2e:fresh` (`apps/hq/e2e/fresh.mjs`) runs them the same way on this machine:

- drops and makes a database of its own, **`tably_e2e`**, on the Compose Postgres (it refuses any database `.env`
  names, and any host but this machine), migrates and seeds it like CI, and empties Redis database 9 for its queues;
- starts its own API, HQ, terminal and kitchen display on their own ports (4300, 4373, 5375, 5376; the Relay test 4310),
  never reusing a running dev server, with CI's settings (one retry, no `.only`);
- passes its arguments to Playwright: `pnpm test:e2e:fresh e2e/clock.spec.ts`;
- `--parts=3` runs all of them in three parts at the same time, each with its own database, Redis database and ports.

It needs `pnpm db:up` and never touches the dev database (`tably`), so it can run next to `pnpm dev`. **Run it
before every push.**

## Operations: runbooks and the launch gate

- `docs/launch-checklist.md`: what is done, what needs the owner before a real venue, and what is postponed.
- `docs/runbooks/backup-restore.md`: backups and restoring them. `pnpm --filter @tably/api restore:drill` dumps a
  database (default `tably_e2e`, only read) and restores it into **`tably_restore_drill`**, checks row counts,
  migrations, forced row-level security, triggers and the books, then drops the copy (`--keep` keeps it). It refuses
  the dev database as a target.
- `docs/staging-steps.md` and `docs/runbooks/staging.md`: the private test copy online (`infra/staging`).
  `bash infra/staging/test.sh` rehearses it on this machine with production settings.
- `docs/runbooks/key-rotation.md`: rotating `JWT_SECRET`, `SESSION_SECRET`, `STATUS_LINK_KEYS` and the others.
- `docs/runbooks/online-ordering.md`: pausing ordering, the human check, guest mail and guest data.
- `pnpm --filter @tably/api load:test [s] [conns]`: load test of the public routes on its own `tably_load`
  database (`docs/load-test.md`).

Work on one package with `pnpm --filter @tably/<name> <script>`, for example `pnpm --filter @tably/ledger test`.

## Running the relay with the terminal and KDS

The relay serves the built terminal and KDS apps on the venue LAN:

```bash
pnpm build
pnpm --filter @tably/relay start     # http://localhost:4100/terminal/ and /kds/
```

It keeps working when the cloud API is unreachable (health shows `degraded`) and retries with backoff.

That is plain HTTP, for development. In production (`NODE_ENV=production`) the Relay serves HTTPS on the venue
network with a certificate the cloud issues for its own hostname, and the console moves to
`http://127.0.0.1:4101/console/` on the venue PC. The API needs a CA for that (`pnpm --filter @tably/api relay:ca <relay domain>`
prints `RELAY_CA_CERT` and `RELAY_CA_KEY`); see `docs/relay-plan.md` §12. Venue PC setup: `docs/venue-pc-setup.md`.

On a venue PC the Relay runs as a Windows service (starts on boot, restarts after a failure):

```bash
pnpm build
pnpm --filter @tably/relay installer   # Windows: apps/relay/release/TablyRelaySetup-<version>.exe
```

Run the setup on the PC (it asks for administrator rights and the Tably cloud API address; silently:
`TablyRelaySetup.exe /quiet /api-url <url> /log setup.log`). It holds Node, so nothing else is installed first. It
registers the service, the firewall rule and the data folder, and adds **Tably Relay** to Apps & features, whose
uninstaller removes them again (`uninstall.exe /quiet [/remove-data]`; the data is kept unless asked). Set
`RELAY_SIGNTOOL_ARGS` (signtool arguments, e.g. `/fd sha256 /tr <timestamp URL> /td sha256 /sha1 <thumbprint>`) to
sign every `.exe` it makes. Automatic updates need a release key: make one with
`pnpm --filter @tably/relay release --new-key <file>` (keep it offline), build the setup with `RELAY_RELEASE_KEY=<file>`,
and for each new version (bump `apps/relay/package.json`) run `RELAY_RELEASE_KEY=<file> pnpm --filter @tably/relay release`
and copy `release/updates/*` to the API's `RELAY_UPDATES_DIR`. A Relay installs it on its own once its drawer is
closed and every change has reached the cloud, and goes back to the previous version if the new one fails its
health check. `pnpm --filter @tably/relay package` makes just the release folder
(`apps/relay/release/tably-relay`, runs as `node relay/main.js`). The Relay build is self-contained (`dist/main.js`
bundles its dependencies, `dist/migrations` its SQLite migrations).

Printers (network ESC/POS receipt printers, port 9100) are added in HQ (Devices > Printers) or on the Relay console's Printing page; kitchen tickets
and receipts then print from the Relay, also without internet. Give each printer a fixed address on the router.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs format check, lint, typecheck, build and tests against
Postgres 18 and Redis service containers, plus the Playwright smoke test.

## Troubleshooting

- **`password authentication failed for user "tably_owner"`**: something else is on the port, or you have an old
  volume. Run `pnpm db:reset`.
- **API tests: "need Postgres"**: run `pnpm db:up` first.
- **`pnpm test:e2e` says "e2e needs the databases"**: Postgres or Redis is not answering (Docker Desktop stopped, or
  `pnpm db:up` not run). Start them and run it again. A failing e2e test leaves its trace in
  `apps/hq/test-results/<test>/trace.zip` (`pnpm --filter @tably/hq exec playwright show-trace <file>`).
- **`ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL` from `[WebServer]` after "15 passed"**: harmless; it is pnpm reporting that
  Playwright stopped the terminal's Vite server at the end of the run.
- **`ERR_PNPM_IGNORED_BUILDS`**: approve the package with `pnpm approve-builds`.
- **`pnpm test:e2e` times out waiting for the servers, or a dev server cannot be reached (`EACCES ::1`)**: some
  machines (a VPN or firewall adapter) refuse connections to the IPv6 loopback, and Node resolves `localhost` to `::1`
  first. The dev proxies and server-side API addresses already use `127.0.0.1` (Vite `/api` and `/relay` proxies, HQ
  `API_URL`, the Relay's `RELAY_API_URL`; check your own `.env` uses `127.0.0.1` too), but the Vite and HQ dev servers
  still listen on `localhost`. Force IPv4: `NODE_OPTIONS=--dns-result-order=ipv4first pnpm test:e2e` (and the same for
  `pnpm dev`). In PowerShell: `$env:NODE_OPTIONS='--dns-result-order=ipv4first'; pnpm test:e2e`.
- **`demo website `**
