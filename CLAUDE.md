# Tably

Multi-tenant SaaS for restaurants, cafes and bars. First release: an offline-capable restaurant POS with a
double-entry ledger, US dollars only (USD, en-US), sales tax added on top of menu prices. Built in phases: phase 0 was the foundation
(scaffolding, tenancy, auth, ledger engine, design system); phase 1 is the online POS (HQ, menu, orders, KDS, payments).

## Architecture

```
Browser / tablet            Venue PC (LAN)                         Cloud
────────────────            ──────────────                         ─────
terminal (POS PWA)  ──┐
kds (kitchen PWA)   ──┼──►  relay (Node + SQLite outbox)  ──sync──►  api (Fastify + Postgres + Redis)
                      │     serves terminal+kds builds                    ▲
hq (web back office) ─┴───────────────────────────────────────────────────┤
storefront (guest site) ──────────────────────────────────────────────────┘
```

- **Tenancy:** Organisation > Business > Location. Every tenant-owned row has `org_id` (NOT NULL) and, where it
  applies, `business_id` / `location_id`. The business is the accounting entity (chart of accounts, tax, currency).
- **Isolation:** PostgreSQL row-level security on `org_id`. RLS is `ENABLE`d and `FORCE`d on every tenant table.
  Business/location access is checked in the application layer (membership scope), not in the database.
- **Offline:** the terminal talks to the Relay on the LAN; the Relay keeps working without internet and pushes its
  outbox to the cloud API when it can. Terminal has its own IndexedDB (Dexie) outbox. Phase 0 has the plumbing
  (empty outboxes, backoff worker) but no synced features yet.
- **Ledger:** every sale, purchase and stock movement must post a balanced journal entry. Posted entries are
  immutable; corrections are reversing entries.

## Folder map

| Path                    | What it is                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`              | Fastify JSON API at `/api/v1`, Zod validation, OpenAPI at `/api/v1/docs`, BullMQ                                                                   |
| `apps/hq`               | React Router 7 (framework mode, SSR) back office. Port 5173                                                                                        |
| `apps/storefront`       | React Router 7 guest storefront (`/<slug>`: menu, pickup hours; `/q/<token>`: quotations; strict CSP). Port 5174                                   |
| `apps/terminal`         | React + Vite PWA, tablet POS, IndexedDB. Port 5175, base `/terminal/`                                                                              |
| `apps/kds`              | React + Vite PWA, kitchen display. Port 5176, base `/kds/`                                                                                         |
| `apps/relay`            | Venue service: SQLite (Drizzle), outbox, sync worker, pairing; serves terminal, kds and the console. Port 4100                                     |
| `apps/relay-console`    | React + Vite console on the venue PC (pairing code, overview). Port 5177, base `/console/`, served by the Relay                                    |
| `packages/domain`       | Shared types, Zod schemas, `Money`, UUIDv7 ids, enums                                                                                              |
| `packages/ledger`       | Pure double-entry engine: `post()`, `reverse()`, `trialBalance()`, `saleEntry()`, US chart template                                                |
| `packages/pos-core`     | Pure POS rules shared by api and relay: `priceLine`, `buildOrder`, `checkPayment`, `planRefund`, `drawerTotals`, `countOutcome`; throws `PosError` |
| `packages/report-files` | A report's tables as a file: `reportFile(format, doc)`: CSV, Excel (own writer) and PDF (`pdfkit`, Inter embedded)                                 |
| `packages/db`           | Drizzle schemas (`/pg` for api, `/sqlite` for relay) and SQL migrations                                                                            |
| `packages/ui`           | Design tokens + Tailwind theme + base components                                                                                                   |
| `packages/config`       | Shared tsconfig bases and ESLint flat config                                                                                                       |
| `infra/postgres`        | `init.sql`: creates the `tably_app` role and the `tably_test` database                                                                             |
| `infra/staging`         | The private test copy on one server: Dockerfile, Compose, Caddy, nightly backup, `./tably` (docs/runbooks/staging.md)                              |

## Commands

```bash
pnpm install
pnpm db:up           # docker compose: Postgres 18 (host port 5433) + Redis (host port 6380)
pnpm db:migrate      # apply Postgres migrations (as tably_owner)
pnpm db:seed         # demo tenant: Harbour Hospitality Group > Nonna's Kitchen > Camden High St (+ demo menu)
pnpm dev             # everything: api 4000, relay 4100, hq 5173, storefront 5174, terminal 5175, kds 5176, relay console 5177
pnpm build | lint | typecheck | test     # all via Turborepo
pnpm format          # Prettier (CI runs format:check)
pnpm test:e2e        # Playwright (HQ); first run: pnpm --filter @tably/hq exec playwright install chromium
pnpm test:e2e:fresh  # the same, like CI: own freshly seeded tably_e2e database and ports (run before every push); --parts=3 = quicker
pnpm db:generate     # after editing packages/db/src/*/schema.ts: generate migrations
pnpm db:reset        # wipe the dev database, migrate and re-seed
pnpm --filter @tably/api load:test [s] [conns]  # public storefront routes on its own tably_load database (docs/load-test.md)
pnpm --filter @tably/api restore:drill [source] [--keep]  # dump + restore into tably_restore_drill, checks, drops it (docs/runbooks/backup-restore.md)
```

Run one package: `pnpm --filter @tably/ledger test`. API integration tests need `pnpm db:up` first; they use
the `tably_test` database and apply migrations themselves.

Dev logins (seed): `owner@harbour.test` / `tably-dev-password`; staff Marco Rossi, PIN `1234`; manager Ana Costa, PIN `4321`;
terminal device token `dev-terminal-token`, kitchen display token `dev-kds-token` (both sent as `x-device-token`).

## Conventions

- **TypeScript everywhere**, `strict` + `noUncheckedIndexedAccess`. ESM only. Workspace packages export their
  TypeScript source directly (no build step); apps bundle them (`tsup` `noExternal`, Vite).
- **Money is integer minor units** (`amountMinor`, cents), never floats. **USD only**: the `currency` column exists
  (default `USD`) so more currencies can be added later, but there is no UI to pick one. Format with
  `formatMinor()` (`$1,234.56`, en-US); read typed amounts with `parseMajor()`. Columns are `BIGINT` named `*_minor`.
  Use `@tably/domain` helpers (`add`, `multiply` rounds half-even, `allocate` never loses a penny).
- **Ids are UUIDv7.** Generate with `newId()`; Postgres defaults to `uuidv7()` (needs Postgres 18).
- **Tenant data access goes through `withTenant(db, orgId, tx => ...)`** (`apps/api/src/db.ts`), which sets the
  transaction-local `app.org_id` that RLS policies read. Never query tenant tables outside it. The runtime role
  `tably_app` cannot bypass RLS; migrations/seed run as `tably_owner`.
- **New tenant table checklist:** `org_id NOT NULL` (+ `business_id` / `location_id` if scoped); composite FKs
  `(parent_id, org_id)` so rows can't reference another org; add it to the RLS list in a new SQL migration and
  to `TENANT_TABLES` in `packages/db/src/pg/schema.ts` (a test fails if they drift).
- **Global tables** (no RLS): `users`, `sessions`, `relay_pairing_requests` (a Relay before it belongs to anyone), `plans` (what Tably sells; read-only for `tably_app`). A person can belong to several organisations through
  `memberships`. Before the tenant is known (login, device lookup) use the `SECURITY DEFINER` functions
  `auth_user_memberships` / `auth_device_by_token_hash`: they are the only cross-tenant reads (plus
  `stock_reconcile_targets()`, ids only, for the hourly stock check, `sales_rollup_targets()`, ids and days, for the
  rollup job, `report_schedule_targets()`, ids of the schedules due, `public_storefront_by_slug()`, the ids of a
  published storefront, for the public API, `public_online_order_by_token()`, an online order's ids from its status token's
  hash, `online_order_expiry_targets(now)`, org ids, for the expiry job, and `online_guest_retention_targets(before)`, org ids, for the
  guest data retention job, `delivery_guest_retention_targets(before)`, the same for deliveries, and `online_guest_mail_targets(since)`, org ids, for guests' e-mails, and
  `stock_method_change_targets()`, ids of the inventory method changes that are due, and `device_notice_targets(silent_since)`, org ids, for the devices job).
- **Ledger:** build a `JournalEntryDraft`, validate with `post()` from `@tably/ledger`, persist with
  `LedgerService`. The database re-checks balance (deferred constraint trigger) and forbids UPDATE/DELETE of
  entries and lines. Reverse with `reverse()`; never edit.
- **Auth:** HQ = email + argon2id password, 15 min JWT + rotating refresh token (reuse revokes all sessions).
  Changing your own password (`POST /me/password`, HQ `/settings/profile`) raises `users.session_epoch`, carried as `ep` in user
  tokens and checked by `requireAuth`, and revokes every session; the caller gets new tokens. **Anything that signs a `typ: 'user'`
  token must set `ep`.** A revoked refresh token counts as stolen only when it had been replaced.
  Terminals = registered device token + tap-your-name + PIN (hashed per membership, 5 failures locks 15 min).
  A PIN is `PIN_MIN_LENGTH` to `PIN_MAX_LENGTH` (4 to 6) digits and nothing tells the tablet how many: `PinPad` with `minLength` shows a button
  (and takes Enter); only a fixed-length code (pairing) submits by itself.
- **Access is read live**: `requireAuth` takes the role, permissions, business and location from `auth_access(user, membership)` (`SECURITY DEFINER`) on
  every request, never from the token's claims; somebody deactivated gets 401 `SESSION_ENDED`, and so does a tablet session at a location the person left. The Relay reads them from its copy of HQ on each request.
- **All locations** (`routes/staff.ts`, HQ Add staff and Manage): `locationId: null` in `POST /staff` / `PATCH /staff/:id`. Finance and Payroll need it. Only
  somebody with all locations gives it (`isOrgWide`, 403 `OUT_OF_SCOPE`), never with a role beyond their own; nobody changes their own locations (400
  `CANNOT_CHANGE_OWN_LOCATIONS`). It needs an HQ login (409 `NEEDS_HQ_LOGIN`) and ends the person's PIN, which belongs to one location. `GET
/staff?locationId=` lists people with all locations too.
- **Roles** (`routes/roles.ts`, `@tably/domain` `roles.ts`, HQ `/staff/roles`): the five system roles never change (409 `SYSTEM_ROLE`, trigger). Owners of the whole
  organisation (403 `OWNERS_ONLY`) copy one (key `custom-<id>`) and choose its permissions; `org:manage` is in the Owner role only. **Nobody gives a role
  that may do more than they may, or changes somebody who has one** (`assertWithin` in `routes/staff.ts`, 403 `BEYOND_YOUR_ACCESS`). Rules that go by role
  key (self-approval, reversing a pay run) do not hold for a copy. **A new permission** goes into `PERMISSIONS` and a group of `PERMISSION_GROUPS`
  (what it needs into `PERMISSION_NEEDS`). `payments:take` is checked for payments and for cash from a guest who pays a debt. A manager's PIN speaks for the
  permission asked about (`approves` in the staff list). Full enforcement on a Relay needs 0.1.7 (`ROLES_RELAY_VERSION`; HQ names older ones).
- **POS rules live in `@tably/pos-core`** (pure, no I/O): the API and the Relay load records, call it, and save the
  result. A rule that both need goes there, not into a route. It throws `PosError(status, code, message)`, which
  the API sends like an `AppError`.
- **API:** routes are Fastify plugins typed with `fastify-type-provider-zod`; schemas live in `@tably/domain`
  when shared. Errors are `{ error: { code, message, details? } }`; throw `AppError`.
- **Scope sweep:** `apps/api/test/scope-sweep.test.ts` calls every documented route naming a business or location with
  another organisation's ids (must not be 2xx: check the business exists, `assertBusinessExists`, not just its scope),
  as a manager of another location, and as a member with no permission (an explicit list of what anyone may read).
- **Drizzle:** pg-core and sqlite-core can't share table definitions, so `packages/db` keeps `pg/` and `sqlite/`
  separately and shares only enums/conventions. Generated migrations live in `packages/db/migrations/*`;
  hand-written SQL (RLS, grants, triggers) goes in a `--custom` migration. Never hand-edit an applied migration.
- **UI:** 8px grid with 4px half-steps (Tailwind spacing step = 8px: `p-0.5` = 4px, `h-4.5` = 36px, `h-5` = 40px),
  radius 6/8/10/12 (`rounded-sm/md/lg/xl`, variables `--tably-radius-*`), Inter (`--tably-font`), type scale `text-caption` ... `text-amount-lg`. Colours are the
  design tokens as Tailwind colours: `bg-background` (page), `bg-surface` (cards, inputs, bars), `bg-muted`,
  `border-border`, `text-foreground` / `text-muted-foreground` (tokens `text` / `text-muted`), `bg-primary`,
  `bg-primary-soft`, `text-on-primary`, and `success|warning|danger|info` each with a `-soft` background.
  Light + dark via `--tably-*` CSS variables (`.dark` class). `packages/ui/src/tokens.ts` mirrors
  `docs/design/03 launch screens/tokens.json` and `styles.css` mirrors `tokens.ts` (`tokens.test.ts` enforces both).
  Buttons: `md` 36px for HQ, `lg` 56px for touch. Components are shadcn-style on Radix; Lucide for icons.

## Design source of truth

- Designs live in `docs/design/` (`00 design system`, HQ Figma exports in `01`/`02`, launch screens with HTML source
  and `tokens.json` in `03 launch screens`). `docs/design-map.md` maps every image to its app, route and status.
- **Before building or changing any screen, open its image in `docs/design/` and check `docs/design-map.md`.**
  Match layout, sizes and states; record deliberate differences and later work in the map.
- Reuse `packages/ui` components (add one there when a pattern repeats, e.g. `StatusPill`, `StatTile`,
  `ConnectionStatus`, `SegmentedControl`, `TabNav`, `Avatar`). **Never hard-code colours**: use the token classes
  (no hex, `bg-white`, `text-black` or Tailwind palette colours like `bg-teal-700`).
- The product is US dollars with tax added on top: where an image shows `£`, `GBP` or `VAT`, show `$` and `Tax`.
- **Style:** Prettier (single quotes, 100 cols), ESLint flat config from `@tably/config/eslint`. Prefer
  `import { type X }` inline type imports.
- **Tests:** Vitest everywhere; fast-check for ledger/money properties; Playwright for HQ e2e.

## HQ (apps/hq) specifics

- HQ never exposes API tokens to the browser. Sign-in happens in a route action; tokens live in an AES-GCM
  encrypted httpOnly cookie (`tably_session`, key from `SESSION_SECRET`, required in production).
- `requireSignIn` (route middleware in `lib/api.server.ts`) loads the session for every signed-in page and refreshes
  tokens ~60s before expiry. Concurrent requests share one refresh: the API treats a reused refresh token as theft.
- Loaders/actions call the API with `api()` / `apiOrThrow()`. The selected location is a plain cookie
  (`tably_location`) set by the `/switch` action.
- **Sidebar and page access**: `HQ_PAGES` (`@tably/domain` `hq-pages.ts`: address, permissions (any of), `businessWide`, plan
  `feature`, `partFor`: who may open it for a part only, also from one location) is the one list behind the sidebar, the page guard (`requirePageAccess`, `lib/page-access.server.ts`) and
  `apps/api/test/hq-shell.test.ts` (a hidden page's API must answer 403, a shown one 200, per role). **A new page**: add it
  there and to `NAV` in `lib/nav.ts` (one module open at a time, at most 3 levels, search `KEYWORDS`). A page outside the
  plan shows a lock; it opens with a banner when records are kept there from before, else as the upgrade page (`RouteError`,
  from the API's `NOT_IN_PLAN`; loaders of such a page must use `apiOrThrow`). Hub cards: `canOpenReport`. Live counts: `GET /me/nav-counts`
  (`routes/hq-shell.ts`; low stock (`stock/low.ts` `isLow`: below par, also at zero and never moved once the first count is posted), online orders waiting, devices silent for 2 min; tablets behind an active Relay are not
  counted), polled through `/nav-counts`. Favourites: `page_favourites`, per membership. In e2e, move with `openPage`
  (`e2e/nav.ts`) and scope in-page links to `getByRole('main')`. What Rayso has and Tably lacks: `docs/sidebar-gap-list.md`.
- **Top bar** (`components/top-bar.tsx`, `docs/design/14 update design/`): sidebar button, search, trading day, sync pill, full screen, account menu. It shrinks by its own
  width (container queries), in this order: search, sync pill, date. The day is `tradingDay` on the location's clock; picking one opens the dashboard's
  custom range (`dayHref`). Never a button that does nothing: language, direction, messages and reservations are "Later" in the design map.
- **Look** (`lib/look.ts`, cookie `tably_look`): personal, read by the server so no page flashes; each value is checked against its list.
  Changed in the Template Customizer (`components/customizer.tsx`) with `useLook()`, whose one store is the cookie; `entry.server.tsx` reads it for every page, refused ones too (**never a
  loader on the root route**: a refused page would lose HQ's sidebar), and `root.tsx` puts it on `<html>`
  (`data-color|radius|font`, `.dark`) and the bars carry `data-shell`. **Colours are in `packages/ui/src/look.ts` only** (each light and dark), written to `look.css`
  by `pnpm --filter @tably/ui look`; only HQ loads it, so the other apps never change. `look.test.ts` holds every combination to 4.5:1. A look changes `--tably-*`
  variables on the screen only: paper stays light, Inter. **Success, warning, danger and info never change**; in the red and rose themes `variant="destructive"` is
  outlined. `sidebar`: `expanded` or `collapsed` (72px of icons, `RailNav`, dots for live counts). Below 1024px the menu panel, which alone has "Find a page".
- **Search** (`components/hq-search.tsx`, `lib/search.ts`, `routes/search.ts`, `POST /businesses/:id/search`, `routes/hq-search.ts`): pages, orders by number, menu
  items, stock items, customers; each group is null without its permission, its plan or the whole business where its page needs that. **What is typed may be a
  guest's name or phone: it travels in a body, never in an address, and never into an SQL value** (a failed query logs them); names are compared in memory.
  Only the last 4 digits of a phone come back. `/menu?item=<id>` opens an item in the menu builder.
- **Notifications** (`@tably/domain` `notifications.ts`, `apps/api/src/notifications/`, `routes/notifications.ts`, `GET /me/notifications`, `POST .../read|read-all`; HQ bell
  `components/notifications.tsx`, `/notifications`): **read from the records themselves** (`feed.ts`: online orders, quarantined events, write-off and transfer requests, refused PINs, refunds), one branch
  per kind with the permission of the page it leads to (`NOTIFICATION_KIND`) and the reader's locations. Only what no record keeps is an event of its own (`notification_events`, insert-only, unique per
  kind, subject and key): stock falling below par (trigger `stock_levels_note_low`, once per fall), devices silent for 5 min and back (job `device-notices`, `noteEveryDevice`), printers (`notePrinters`).
  `notification_reads` = who read what, per membership. New = not read **and** still to deal with (`live`), at most 30 days old; nothing from before `organisations.notifications_from` or before the person joined,
  except what still waits (`waits`). The bell's number is `NavCounts.notifications`: one query, stops at 100, each branch needs an index on its place. **No guest's name, phone or e-mail, no reason and no
  note, ever.** A click posts to `/notifications/open`, where `openingOf` works out the page on the server and sets HQ to its location when needed. **A new kind**: `NOTIFICATION_KIND`, `notificationText`, a source, `openingOf`, `oneOfEach` in the test.
- **Dashboard** (`/`, `routes/overview.tsx`, `GET /businesses/:id/dashboard`, `routes/dashboard.ts`, `reports/dashboard.ts`): each
  part is null without its permission. Current figures are `loadSalesSummary`'s, so they equal the sales report's; the
  average order is net sales **after refunds** over the orders, here and in every sales report but the staff one; the
  comparison is the same weekdays whole weeks earlier (`comparisonShift`), cut at the same local time on each location's clock
  (`planOf`; a silent Relay's last sync instead of now). "Closed today" comes from the storefront's hours. Getting started
  (`SETUP_STEPS`) shows until the location's first sale.
- **Times are the location's**, never the browser's: `useClock()` (selected location) or `useClockOf()(locationId)`
  (`components/location-clock.tsx`, `lib/clock.ts`). `routes/pages.test.tsx` fails on a date formatted without a `timeZone`.
- Dialog forms use `useFetcher` + `useDialogState` (closes on success, no setState-in-effect).
- e2e (`pnpm test:e2e`) starts the real API and HQ; it needs `pnpm db:up && pnpm db:migrate && pnpm db:seed`.
  `e2e/inventory.spec.ts` makes its own locations, items and suppliers and **removes them again, with their stock, bills and
  journal entries, even when it fails** (`e2e/purge.ts`: connects as the schema owner, triggers off for its own transaction, only
  ids / `E2E ` names it is given, local databases only; needs `DATABASE_OWNER_URL`, read from `.env` when unset).
  After its work it deletes rows left without their parent (`deleteOrphans`: FKs are off while it purges).
  `e2e/relay-offline.spec.ts` also builds the terminal and starts a **real Relay** (node + tsx, own SQLite file in a temp
  folder, port 4110), pairs it with the API, stops it mid-order and starts it again; it revokes the Relay at the end.
- Role permissions are (re)written by the seed (`seedOrganisation` upserts system roles). After adding a permission,
  re-run `pnpm db:seed` on dev databases.

## Menu

- Menu data is **per business** (tax categories, kitchen stations, categories, items, modifier groups); a location
  can override an item's price or availability (`item_location_overrides`). Prices are integer cents and **before tax**; sales tax is added on top.
- Managing the menu needs `menu:manage` **business-wide** (location-scoped managers get 403). POS devices read the
  resolved menu from `GET /locations/:id/menu` (archived and unavailable things removed).
- **Item availability** (`routes/availability.ts`, HQ `/menu/availability`): `GET /locations/:id/item-availability`, `PUT
/locations/:id/items/:itemId/availability` (`menu:manage`, **the location's own manager too**; allowed at a Relay location). Every
  writer (HQ, KDS, price override, Relay event) goes through `setAvailability` (`availability.ts`): the latest decision wins, by
  `item_location_overrides.availability_at`; a Relay event older than it (cloud clock, `clockOffsetMs`) changes nothing. On the
  Relay a row of `item_availability` counts only until its event is confirmed and an HQ copy asked for afterwards is in
  (`HqData.pull`). The terminal reads the menu again every 15 s while an order is open.
- **Bulk edit** (HQ `/menu/bulk`, `lib/bulk-edit.ts`, `PATCH /businesses/:id/menu-items/bulk`, `menu:manage` business-wide): prices
  (standard and per location), tax, station and availability of up to 500 items in one transaction, after a preview. Each
  change carries `from`, what the person saw; when that is no longer so nothing is saved (409 `MENU_CHANGED`).
- **Sales account** (`menu_categories.revenue_account_id`, HQ `/menu/setup`): chosen when a category is added or edited, from the menu's
  `revenueAccounts` (active revenue accounts, never 4900: 400 otherwise). None = 4000 Food sales. Order lines snapshot it, so a change counts for
  what is ordered from then on. `salesAccountHint` (`@tably/domain`) marks drinks that sell to 4000 and food that sells to 4010: a hint only.
- Courses: order lines store a course number; `businesses.course_names` names them (default Starters, Mains, Desserts,
  at most `MAX_COURSE`). `PUT /businesses/:id/course-names` (`menu:manage`); POS menu and KDS board carry `courseNames`;
  show them with `courseName(names, n)` (falls back to "Course n").
- **Photos** (`apps/api/src/photos.ts`, `routes/photos.ts`, tenant table `photos`, kinds `menu` / `logo`): `PUT|DELETE
/menu-items/:id/photo`. Known by their bytes (JPEG / PNG / WebP, 5 MB, 50 MP), decoded and **made again** with `sharp` (WebP,
  1200x900 and a 400x300 thumb; no metadata). A changed photo is a new row with a new id and the old one is deleted, so
  `GET /photos/:id` may be cached for good. The menu carries `photoId` only. HQ and the storefront serve them from their own
  address (`/photos/:id`, `/:slug/photos/:id`); the Relay fetches the menu's after each snapshot (`PhotoStore`) and the terminal keeps
  thumbs in Dexie (`apps/terminal/src/photos.ts`): the order screen never waits for one, and they show offline.
- HQ builder: `/menu` (items), `/menu/modifiers`, `/menu/setup` (categories, tax, stations, courses). It edits the business of
  the selected location. `seedDemoMenu` only seeds a business that has no categories yet.

- **Default tax rate**: `businesses.default_tax_category_id`, chosen in HQ Settings (`PATCH /businesses/:id`); new items start with it.
  Adding a rate never changes it (only a business's first rate becomes it by itself); it cannot be archived (409 `DEFAULT_TAX_RATE`).

## Orders & terminal (phase 1)

- Tables: `dining_tables` per location (`posX/posY` are 0-100 % of the floor area). Orders: `orders` (one open per table,
  enforced by a partial unique index), `order_lines` (name, price, tax rate, modifiers are **snapshots**),
  `kitchen_tickets` (one per station per send), `order_counters` (numbers restart each trading day).
- **Tables in HQ** (`routes/tables.ts`, `/tables`, `location:manage`): `GET|POST /locations/:id/tables`, `PATCH /tables/:id`, `POST
/locations/:id/areas|areas/rename|areas/remove`. An area is the text its tables carry. Removing = `is_active: false` (names are
  unique among active tables only), 409 `TABLE_IN_USE` with an open order; opening an order share-locks the table row, so the
  two cannot cross. A table removed while the Relay had an unsynced order stays on both floors until that bill is closed, and an
  order queued on a tablet offline is still taken for it.
- The server prices every line from the location's POS menu and validates modifier min/max; clients never send prices.
- **Bill requested** (`orders.bill_requested_at`, `PATCH /orders/:id { billRequested }`): set on the terminal, offline too; adding
  an item clears it. `tableState` (`@tably/domain` `floor-state.ts`) is how a table stands, the same on the terminal and in HQ;
  colours `tableStateLook` (`@tably/ui`). `GET /terminal/staff` marks who is `onShift` (an open time entry there).
- **Tables and waiters** (`docs/phase-10-plan.md` part 2; pos-core `moves.ts`, `@tably/domain` `order-moves.ts`, API `orders/moves.ts` + `routes/order-moves.ts`, Relay `move-routes.ts` + `waiter.ts`, till `move-bill.tsx` + `bills.ts`):
  `POST /orders/:id/move|merge|move-items|hand-over`. **Nothing is priced again, sent again, posted or taken from stock**: lines and tickets change their bill. Each is one insert-only `order_moves` row whose id the tablet makes (sent twice, done
  once; other content 409 `MOVE_EXISTS`) and carries both bills' versions. Joining and moving items are refused with a payment (`HAS_PAYMENTS`), a split (`orders.split_at`, set while Split bill is open; 409 `BILL_IS_SPLIT`) or an online order. Never
  offline. **Lock order: table, bills by id, tickets.** A line that leaves takes its share of the bill's discount along (`order_lines.carried`, counted by `discountsOf`: **a new reader of discounts must count it**). Before tax the bills after a move are exactly those before it: `keepACent`, else 409 `NOTHING_LEFT_TO_PAY`; plan from `inBillOrder` lines and save `into` / `onto` of the plan too. A bill that was joined is `void` with
  `merged_into`: not a cancelled one, so a list of cancelled bills leaves it out. A ticket cut in two has `split_from_id` and counts once in the kitchen's times.
- **Whose bill it is**: `orders.server_membership_id` (a handover changes it), else `opened_by`, which never changes and is what sales by staff go by. **Protected** (`locations.protect_waiter_bills`, off, HQ `/locations/:id/bills`): a change
  to a colleague's bill needs `orders:change_others` or a PIN that opens it for that person for 15 minutes (`POST /orders/:id/unlock`), else 403 `NOT_YOUR_BILL`. **A new route that changes an order must check it** (pos-core `checkWaiter`). Looking, printing and
  "bill asked for" stay open.
- **The floor plan** (`docs/design/15 kitchen and terminal/`; `@tably/ui` `floor-plan.tsx`, terminal `floor-room.tsx` + `floor-layout.ts` + `my-tables.tsx`, HQ `/tables`): both plans are drawn on the design's 922 x 408, table shapes by seats
  (`tableShape`). `posX` is a table's middle, `posY` its top, chairs included. The tablet never lets two tables overlap: `layoutTables` moves them on that screen only, never in the data. What a table shows first: `floorState` (food ready, bill, over 90 min, ordered, seated).
- **Room backgrounds** (`floor_rooms`, one row per location and area, `PUT /locations/:id/areas/room`, `location:manage`; `ROOM_BACKGROUNDS`): decoration only (`RoomBackground`: `aria-hidden`, no taps, tokens). An area without a row is plain, and so is a key an app does not
  know: reading takes any word. Renaming an area keeps its row; whatever can take the last table of an area calls `dropEmptyRooms`. They go to the Relay with the tables (`snapshot.rooms`, missing in older copies).
- **Live floor** (HQ `/floor`, `routes/live-floor.ts`, `GET /locations/:id/live-floor`, `pos:use`): tables, orders and how far the
  kitchen is. `POST /orders/:id/move` moves an order to a free table (cloud locations only: 409 `RELAY_OWNED`).
- **Order types** (`@tably/domain` `order-types.ts`, `delivery.ts`): `dine_in`, `takeaway`, `delivery`. **Never write `tableName ? … : 'Takeaway'`**: `orderPlace(order)` names it. A delivery is a takeaway with
  `orders.delivery` (`{ name, phone, address }`), placed only through `POST /orders/place` (pos-core `checkNewOrder`), corrected with `PATCH /orders/:id { delivery }` (`checkDelivery`). Phone and address are on the open order and its
  receipt **only**: lists on the till take `withoutContact`, the kitchen and its paper `guestFirstName`, HQ nothing. It counts as a `venue` sale and a section of its own.
- `orders.version` bumps on every change; clients send it back and get 409 `VERSION_CONFLICT` when stale.
- Pending lines are freely editable/removable; sent lines can only be voided (`orders:void` + reason) and stay on record.
- **Fast entry** (`apps/terminal/src/quick-add.tsx`): `findItems` searches all categories of the menu the tablet holds, and the quantity pad (`pressQuantity`, 1 to 99) applies to the next item tapped,
  then goes back to 1. Neither calls the server, so both work offline. On the floor a busy table shows total and minutes, guests in My tables and the spoken label; `textFor` (`table-label.ts`) picks the text size that fits.
- **Order taking** (`docs/kitchen-terminal-plan.md` part 3; terminal `new-order.tsx` + `draft.ts`; `menu-panel.tsx` and `order-parts.tsx` are shared with the open order, `order-screen.tsx`): a draft per person and location in the tablet's
  own Dexie table `drafts`, never on the server, gone after 24 hours. `POST /orders/place` (`@tably/domain` `place-order.ts`, pos-core `place.ts`, API `orders/open.ts`, Relay `pos-routes.ts`) opens, adds, discounts and sends in one
  transaction. **The draft makes the order's id**: the same again answers the order that is there, other content is 409 `ORDER_EXISTS`. The tablet sends the prices it showed and the total: 409 `MENU_CHANGED` names what is sold out or costs
  something else, `TABLE_OCCUPIED` the bill at the table; nothing is added or changed without the waiter. Offline it is one queued change; its discount is another behind it. **What an older Relay cannot do** is asked with
  `relayLink.can(feature)` (`VENUE_FEATURES`, in `GET /venue`).
- Tax: **added on top only** (there is no tax-inclusive/VAT mode, and the UI says "Tax", never "VAT"). Rates are stored in
  parts per million (`ratePpm`: 88_750 = 8.875%; demo business: one "Sales tax" rate). `computeTax()` (`@tably/domain`)
  works tax out per line, exact BigInt maths, half-even, so net + tax = gross to the cent; order totals sum the lines.
  `tradingDay()` maps a time to the location's trading day (`dayRolloverHour`).
- Terminal (`apps/terminal`): pairs with a device token (dev builds default to the seeded `dev-terminal-token`), PIN
  sign-in, floor plan, order screen. It calls the API directly (Vite proxies `/api` to :4000, `VITE_API_PROXY`); the Relay
  joins in phase 2. Staff tokens last 15 min, then the PIN screen returns.

## Payments (slice 5)

- `payments` (tenant table, insert-only: `tably_app` has no UPDATE/DELETE and a trigger refuses them): `method` cash or
  card, `amount_minor` (towards the bill), cash `tendered_minor` / `change_minor`, card `reference` = the card machine's
  approval code only (letters/digits, max 12; **never card numbers**), `label` = the split part paid ("Seat 2",
  "Guest 1", "1 of 3"). Card payments are taken on a separate card machine; the POS only records them.
- `POST /orders/:id/payments` (`pos:use`): refuses unsent items, more than the balance, a part already paid. When the
  balance reaches 0 the order becomes `paid` (table freed) and `saleEntry()` posts the sale in the same transaction
  (cash 1000, card clearing 1010, revenue per line's account or 4000, tax 2100). Orders with payments cannot be cancelled,
  and no change may take the total below what was paid (409 `BELOW_PAID`). `GET /orders/:id/receipt`: lines before tax,
  tax per rate, total, payments.
- Orders carry `payments`, `paidMinor`, `balanceMinor`. Split maths is `splitBill` / `splitBySeat` / `splitEvenly` in
  `@tably/domain` (net and tax divided with `allocate`, parts add up to the cent; items without a seat are shared).
- Terminal: Pay / Split bill on the order screen, `PaymentScreen` (cash with `AmountPad`, quick notes, change due; card),
  `SplitScreen` (by seat, by item, equal), `ReceiptScreen` (print). Split arrangements live on the terminal only.
- **Bill before payment**: "Print bill" on the order screen (everything sent, money left to pay) opens `ReceiptScreen` with `bill`, from the same receipt routes. `unpaidMark` (`@tably/domain`) is the one place that says
  NOT PAID, or NOT PAID IN FULL once a part was paid; `ReceiptPaper` and the Relay's `print-layouts.ts` both use it, and a paid bill's receipt has neither: its first print has no mark, every later one says **COPY** (`orders.receipt_printed_at`; `printId` keeps one print asked for twice the first). Print marks the bill as asked for first, then keeps the second
  currency's rate like any print; looking does neither.
- Tips: `payments.tip_minor` on top of the amount (never reduces the balance). Cash tendered = amount + tip + change.
  The sale entry debits tenders with amount + tip and credits the tips to **2200 Tips payable** (`saleEntry({ tips })`),
  never sales. Terminal Tip row: No tip / 15 / 18 / 20% (`TIP_PRESETS`, `tipForPercent`, % of the amount due incl. tax)
  / Custom. Receipts list each tip, "Tips" and "Total with tips".
- Voids: `POST /orders/:id/lines/:lineId/void` (sent lines, open orders; reason required). Lines keep `void_reason`,
  `voided_by_name`, `void_approved_by_name`. The order is not in the ledger yet, so nothing is posted.
- Manager approval: someone without the permission sends `approval: { membershipId, pin }`; `AuthService.approve()`
  checks the PIN at the terminal's location (same lockout as sign-in, own transaction) and the permission. A wrong
  approval PIN is **403** `INVALID_PIN` (the session is fine; 401 would sign the terminal out). `GET /terminal/staff`
  marks managers with `canApprove`. Terminal: `ApprovalDialog` (reason presets + manager PIN).
- **Complimentary** (pos-core `comps.ts`, `order_lines.comps`): part of a sent line, or the whole bill, given free with a reason
  (`orders:void` or a manager's PIN). `POST /orders/:id/comps` (no `lines` = the whole bill, which closes; 409 `HAS_PAYMENTS`),
  `POST /orders/:id/lines/:lineId/uncomp`, `POST /orders/:id/close` (nothing left to pay). Neither a void nor a discount: **the
  line stays at $0, so no revenue and no sales tax is posted**; a bill given free posts no sale entry. Its ingredients leave
  stock like any sale, their cost on **5110 Complimentary items** instead of 5000-5020 (`splitCost`, by quantity). Count what a
  guest pays for with `chargedQuantity(line)`, never `line.quantity` (refunds, sales units). Every way a bill becomes paid
  goes through `settleBill` (`ledger/settle.ts`). Report: `GET /businesses/:id/complimentary` (by item, reason, who gave it;
  bills closed on the days), HQ `/reports/operations/complimentary`; X / Z reports list them apart.
- **Staff discounts** (pos-core `discounts.ts`, `@tably/domain` `discounts.ts`, `routes/discounts.ts`, `docs/promotions-plan.md`): a % or $ off a sent
  line (`order_lines.discount`) or the bill (`orders.discount`), one of each, kept as a snapshot; `buildOrder` works the amounts out each
  time (`discountsOf`), before tax, divided over the lines with `allocate`. **`netMinor` and `subtotalMinor` are after discounts**; what the
  menu charged is `menuSubtotal(order)`. Never down to $0. List and staff limit per business (`discounts`, `businesses.discount_staff_*`; HQ
  `/menu/discounts`, `menu:manage` business-wide), sent with the POS menu. `POST /orders/:id/discount|discount/remove`: above the limit or typed by
  hand needs `orders:discount` or a PIN, and a reason (`planDiscount`). Alcohol = a category's `is_alcohol`, copied to the line. The sale
  entry credits revenue at menu price and debits **4900 Discounts given**; a refund gives back what was paid and credits 4900 its share
  (`refund_lines.discount_minor`). Offline like comps (`pos.discount`). Report `GET /businesses/:id/discounts-given` equals 4900; audit inbox kind
  `discount` (a manager's, or given after the bill was asked for).
- Refunds: `POST /orders/:id/refunds` (paid bills, `payments:refund` or approval; reason required; `lines` with quantities
  or everything left; `includeTips` on full refunds). A refund is a new `payments` row with `kind = 'refund'` plus
  `refund_lines` (both insert-only) and a reversing entry from `refundEntry()` dated the day of the refund (debit sales,
  2100, 2200; credit 1000 / 1010). The last of a line gives back exactly what is left, so refunds never exceed what was
  paid. Orders carry `refundedMinor`, `refundedTipsMinor` and per line `refundedQuantity`. `GET /locations/:id/orders`
  lists the day's closed bills (terminal: Closed bills > Refund screen).
- Offline: on a Relay location the same payment, refund and drawer routes run on the Relay (Relay slice 6).
- Not yet: mobile payments. Guest credit: below.

## Customers and guest credit

- **Customers** (`routes/customers.ts`, `customers/accounts.ts`, `@tably/domain` `customers.ts`; HQ `/customers`, `/customers/:id`): per business, added in HQ
  with consent (`consentOn`; `offers_ok_on` apart). Guests of online orders are **never** copied in. `customers:manage` (owners,
  managers) follows the member's scope for bills; accounts, holds and settings need it business-wide. Delete on request empties the
  details (`erased_at`, "Deleted customer"), 409 `STILL_OWED` unless the balance is 0. **A customer's name never goes into a journal
  entry or a Relay event**, only their id. The till finds them by name or phone (`GET /locations/:id/customers`, `pos:use`): name, last 4
  digits, credit, never an e-mail. **Staff add one at the till** (`POST /locations/:id/customers`, `pos:use`: name, phone, their consent; a number already
  known answers that customer, `existing`), never an account. `orders.customer_id` says whose bill it is (`PATCH /orders/:id { customerId }`, offline too).
- **Guest credit** = money a guest owes. A payment with `method: 'account'` + `customerId` (no tip) closes the bill like any other: the sale and
  its tax post that day, Dr **1050 Owed by guests**. `payments.due_on` = the day + the account's `due_days`. One `guest_accounts` row per
  customer, valid at every location; the balance is always worked out (`settleCredit`: charges - refunds to the account - `guest_credit_entries` not
  undone, oldest due first), never stored.
- **A manager is needed** (403 `APPROVAL_REQUIRED`: a PIN, or somebody with `customers:manage` signed in; pos-core `checkCredit`) when the account is on hold, the bill goes
  over the limit, or the Relay has not heard from the cloud for 2 min (`mayBeOld`). On hold = by hand, or `creditHold`: the oldest unpaid bill
  is `businesses.credit_hold_days` late (default 30, null = never). Everything about one account queues on `lockAccount`.
- **Paying** (`POST /customers/:id/credit/payments`: bank 1100, card 1010, cash into the open drawer today; never more than owed) and **write-offs** are
  insert-only with a form-made id; undo once (`POST /guest-credit-entries/:id/undo`: one person, kept by name and membership).
- **Write-offs need two people** (`customers/write-offs.ts`, `@tably/domain` `write-offs.ts`, `write_off_requests`): `POST /customers/:id/credit/write-offs` only **asks**
  (`customers:manage`, own venue is enough; posts nothing, one waiting per customer). `POST /write-off-requests/:id/approve` (`customers:write_off`, all locations) looks at the debt
  again (409 `MORE_THAN_OWED`) and posts Dr **6600 Guest credit written off**, the entry having **the request's id**; `/reject` (reason), `/withdraw` (whoever asked). Never one's own (403
  `OWN_REQUEST`, by user), except somebody who is alone: nobody else with an HQ login may (`isAlone`, worked out at the yes), `own: true`, marked "Own approval". Triggers back it up.
  Register: `GET /businesses/:id/write-offs` (`reports:write_offs`, whole business, never e-mailed), HQ `/reports/write-offs`; with what was typed by hand it equals 6600.
  Cash at the till: cash in with a `customerId` (`POST /shifts/:id/cash`, `pos:use`, `postDrawerCredit`; the record's id is the cash
  movement's). Undoing cash of a drawer counted since settles against 6100 (`countedDrawerReversal`).
- **A refund goes back the way the bill was paid** (pos-core `refundTenders`, one `payments` row, event and entry per way: `refunds`):
  cash or card up to what was paid in money, the rest off the accounts, each up to its share; to `account` never more than the
  accounts hold (409 `REFUND_TO_MONEY`). An item cut in two has quantity 0 on all but its last `refund_lines` piece; a tip going
  back alone has no lines.
- The hourly check compares balances with 1050 (`reconcileCredit`). `test/money-agrees.test.ts` does random sales, discounts, refunds,
  voids, debts and write-offs and compares the reports, books, drawer and balances after each step: **extend it with a new kind of money**.
- HQ `/guest-credit` (`GET /businesses/:id/guest-credit`): by how late, over the limit (`creditOverLimit` in the nav counts), compared with 1050 (`matchesBooks`).
- **On a Relay** (`apps/relay/src/customers.ts` `CustomerBook`, SQLite `hq_customers`): the snapshot answer carries `customers` beside the HQ copy (own
  version; `lastSeq` = the Relay's events its balances count; the Relay adds its own later ones). The cloud never refuses such a
  payment for its limit: the account shows as over. No payment on a tablet cut off from its Relay.
  Customers added there go up as `customer.added`, **the one event with a name and phone**: emptied from the outbox once the cloud's
  copy counts it (`forgetNames`), and from the quarantine after a replay. A debt paid in cash is `cash.moved` with `credit`; one paid
  elsewhere too leaves the guest in credit. A deleted customer whose late bill moved the balance shows as "Deleted customer" until settled.
- **Two copies of one customer** (`customers/merge.ts`, HQ `/customers/:id/merge`, `GET|POST /customers/:id/merge`, `customers:manage` business-wide): a preview
  first, whose `version` goes back with the merge (409 `CUSTOMERS_CHANGED`). **No bill, payment or entry is rewritten**: the copy gets `customers.merged_into_id`
  (always the customer kept in the end; `erased_at` too), and **whoever reads a `customer_id` from a record resolves it** (`keptId`, `keptCustomers`, `idsOf`, or a
  join on `merged_into_id`), so bills a Relay sends later for the copy count too. The kept one's details and limit win, what they lack is filled in, a hold on
  either stays. Who did it: `customer_merges` (insert-only). It cannot be undone. Deleting the kept customer empties the copies' names too.
- **Paying credit back** (`POST /customers/:id/credit/payouts`, `customers:write_off`, owners only): a `guest_credit_entries` row of kind `payout`, Dr 1050, Cr 1100 or
  1000 (`guestCreditPayoutEntry`), by bank or from the open cloud drawer (`payFromDrawer`: 409 `RELAY_OWNED` at a Relay location); 409 `MORE_THAN_CREDIT`.
  `notInSync` names locations whose Relay may still send bills; HQ warns with it.
- **Segments** (`routes/customer-segments.ts`, `@tably/domain` `segments.ts`, table `customer_segments`, HQ `/customers/segments`): saved rules (visits, spending over a period,
  last visit), worked out on each read over the reader's locations, to look at and export only: **nothing is sent**. Every row and file says who agreed
  to offers (`offers_ok_on`). Saving needs `customers:manage` business-wide.
- **Customer ledger and statements** (`routes/debt-reports.ts`, `finance/debts.ts`, `@tably/domain` `customer-ledger.ts`; HQ `/reports/customer-ledger`,
  `/customers/:id/statement`; `reports:customer_ledger`, whole business only, never e-mailed): opening, charged, refunded, paid, written off, paid back, closing
  between any two days. **Amounts come from the records, days from their journal entries** (`order`, `refund`, `guest_credit_*`), so it equals 1050 on
  any day. An undone record stays on its day and its opposite counts below zero on the day it was undone (`loadAccounts` leaves it out: right for today
  only). Bills still open are in no figure (`onOpenBillsMinor`). A new source that moves 1050 must be added to `creditMovements`.
- **Invoices** (`docs/phase-9-plan.md` §7; `apps/api/src/invoices/`, `routes/invoices.ts`, `@tably/domain` `invoices.ts`; HQ `/invoices`, `/settings/invoices`): `invoices.kind` `bills` = a list of
  bills already on the account, **posts nothing** (the till did; a bill is on one live invoice, it can be withdrawn), `sale` = typed lines, posts once when issued (`invoiceEntry`, Dr 1050,
  Cr the lines' accounts (default **4020 Catering and invoices**, never 4900) and 2100; takes no stock). A draft has no number and no entry. **Issued never changes** (triggers; what is
  printed is kept in `printed`, also after the customer is deleted); a credit note corrects it (`creditNoteEntry`, `invoices:credit`, owners), never by more than is left. Numbers are gapless per
  business (`takeNumber`, taken last: account, then invoice, then `invoice_settings`; a trigger checks each was used); the first number is `business:manage` and fixed once one is issued.
  Lines are worked out by `workOutBillLine`, what a credit note gives back by `creditOf`. Dates are a person's: 409 `PERIOD_LOCKED`, not in `POSTS_LATE`. No tax only for a customer with a reason
  and certificate number (`customers.exempt_*`). PDF: `invoicePdf` (`@tably/report-files`); e-mails are listed (`invoice_mails`).
- **Sales have four sources**: `order`, `refund`, `invoice`, `credit_note`. Typed invoices are the `invoice` channel (`SalesSummary.invoices`): in net, tax and total, and in the labour report's net sales;
  **not** in orders, average, hours, items, staff, covers, the payments list, a customer's visits and spending, or the inventory report's food cost. **A new report of sales must say which it means.**
- **Quotations** (`docs/phase-9-plan.md` §7.12; `apps/api/src/quotations/`, `routes/quotations.ts`, `routes/public-quotations.ts`, `@tably/domain` `quotations.ts`; HQ `/quotations`, `quotations:manage`): **post nothing, ever**. A change is a new version
  (`quotation_versions`; a sent one never changes, triggers) with a new secret link `<storefront>/q/<token>` (HMAC of the version's id under `STATUS_LINK_KEYS`, only its hash is stored; the token travels in a body). One answer per version;
  a yes makes one draft invoice in the same transaction (`invoices.quotation_id` unique, a deferred trigger checks both ways) and drops a change not sent yet. **Lock order: customer, quotation, then `invoice_settings` for the number.** The form's
  lines are the invoice's (`components/invoice-lines.tsx`). `@fastify/rate-limit` runs only one limiter per request: a second one is `app.createRateLimit`, called by hand.
- **Staff credit** (`docs/phase-9-plan.md` §9; `customers/staff-accounts.ts`, `routes/staff-credit.ts`, `@tably/domain` `staff-credit.ts`; HQ `/staff/credit`, `/reports/staff-credit`; `staff_credit:manage`, owners): off by default
  (`businesses.staff_credit_enabled`). A staff account is a `customers` row with `membership_id` (name only, kept by triggers), so its bills, payments and write-offs are the guests' tables, on **1060 Owed by staff** instead of 1050
  (`owedCode`). **Staff are no customers**: `loadAccounts` answers guests unless asked for staff or for ids; look a customer up with `customerIn` (never finds staff), whoever owes with `holderIn`. What HQ does with an account is
  `customers/desk.ts` for both. **A manager approves every bill on one; over the limit, on hold, off or left is refused, PIN or not** (pos-core `checkCredit`). **Nobody does anything to their own**
  (`assertNotOwn`, 403 `OWN_CREDIT`), compared by person (user), not membership; no exception for a lone owner. Till: what a colleague owes is hidden (`shown: false`) from people who may not approve. Repaid from wages: `method: 'wages'` names a
  posted pay run, never more than its results took off, Dr 2420; that run is not reversed before the repayment is undone. **Tably never suggests a deduction.** Relays older than 0.1.11 (`STAFF_CREDIT_RELAY_VERSION`) are not sent these accounts.
- **Debts moved** (`customers/transfers.ts`, `credit_transfers`, `@tably/domain` `credit-transfers.ts`; HQ "Move debt…", `/reports/credit-transfers`): between two customers or two staff, never across. One asks, another with `credit:transfer` who is
  neither of the two agrees (403 `OWN_REQUEST`), and only that posts: both lines on the same account (source `credit_transfer`), so 1050 and 1060 stay. What arrives is a "bill" with `movedFrom` (no order, no invoice, never on an invoice), due when
  the oldest bill it came from was. Undone once, unless paid since (409 `ALREADY_PAID`). Statements and ledgers have them as `moved_in` / `moved_out`.
  Lock order for all of these: customers of the business, accounts by id (`lockAccount`), then the request.
- **A route HQ alone uses takes `requireUser` or `requirePermission`, never `requireAuth`**: a till's PIN session passes the latter.
- Loyalty is planned, not built: `docs/loyalty-plan.md`, mockups in `docs/design/10 loyalty/`.
- Not built: monthly statements, deposits, undoing a merge.

## Shifts and cash-up

- `shifts` (one open drawer per location, partial unique index; closed shifts cannot change, a trigger refuses it):
  float, then at the count `counted_at` / `counted_by_name`, `expected_minor`, `counted_minor`, `difference_minor`
  (counted - expected), `count_detail` (pieces per denomination), and at close who closed and who approved. `cash_movements` (insert-only): paid in / paid out with a reason.
- **Cash needs an open shift**: cash payments and cash refunds get `payments.shift_id` (409 `NO_OPEN_SHIFT` otherwise;
  the check is `NOT VALID` so older rows pass). Card payments join the open shift when there is one.
  Expected = float + cash amounts + cash tips - cash refunds + paid in - paid out.
- **Blind count is enforced by the API**: until the count is submitted, the shift's `expectedMinor`, `cashSalesMinor`,
  `cashTipsMinor` and `cashRefundsMinor` are `null` in every response, and the X report needs `shifts:manage`.
  `POST /shifts/:id/count` saves the count and only then returns expected and difference; a recount needs
  `shifts:manage` or approval (recorded in `counted_by_name`). After the count no cash moves (409 `DRAWER_COUNTED`
  for cash in/out, cash payments and cash refunds) and close uses the saved count (409 `NOT_COUNTED` before it).
- API (`routes/shifts.ts`): `GET /locations/:id/shift`, `GET /shifts/:id`, `POST /locations/:id/shifts` (float),
  `POST /shifts/:id/cash` (out needs `shifts:manage` or approval), `POST /shifts/:id/count`, `POST /shifts/:id/close`
  (outside `CASH_TOLERANCE_MINOR` = $5.00 needs `shifts:manage` or approval), `GET /shifts/:id/report` (X while open,
  Z when closed: sales, tax per rate, tips, payments by type, refunds, voids, cash).
- Terminal: Cash drawer (floor) > open with a float, cash in / out, X report, Close shift (design terminal-08: blind count
  by `DENOMINATIONS`, then expected vs counted and over/short; Recount asks a manager), Z report (print).
- Ledger (`cashMovementEntry` / `cashOverShortEntry` in `@tably/ledger`, posted in the same transaction): cash in debits
  1000 and credits **1020 Cash in transit** (from the safe or bank), a paid out debits
  **6200 Paid outs** and credits 1000 (source `cash_movement`); at close an over debits 1000 / credits **6100 Cash
  over/short**, a short the reverse (source `shift_close`, nothing when the drawer balances). Migration 0022 adds the
  three accounts to existing charts.
- **Expenses from the drawer**: cash out with an `accountId` (`GET /locations/:id/expense-categories`: active expense accounts
  staff may use, `isDrawerExpenseAccount`) is an expense: `postDrawerExpense` writes an `expenses` row with the cash movement's
  id and `expenseEntry` (Dr the category, Cr 1000), instead of 6200. `id` is the tablet's: the same cash sent twice moves once.
  From a Relay it never fails: an archived category goes to 6200 with its name, a locked month to the first open day.
  Starter categories: `EXPENSE_CATEGORY_CODES` (6300, 6500-6550); migration 0110 gives them to older businesses, skipping
  what they already have under another code or name.
- **Order panel** (`routes/order-details.ts`, `GET /orders/:id/details`, `@tably/domain` `order-details.ts`; HQ `OrderPanel` / `OrderLink`,
  open while the address has `?order=<id>`): `pos:use` or `reports:read`, own locations only. Parts are left out, not blanked, by
  permission: money needs `payments:take` or `reports:read`, journal entries `finance:view`, the online guest `pos:use`, refused
  PINs `orders:void`. View only. Name an order on an HQ page with `OrderLink`.
- **Orders list and audit inbox** (`routes/order-lists.ts`, HQ `/orders`, `/orders/audit`): `GET /businesses/:id/orders` (`reports:read`, by
  scope, by the trading day an order was opened). `GET /businesses/:id/order-audit` (`orders:void`): voids, refunds, quarantined Relay
  events and `relay.*` audit rows of the last `ORDER_AUDIT_DAYS` (90; an open sync problem stays), read from their own tables. Only the
  **sign-off** is stored (`order_audit_signoffs`, insert-only, one per kind and record); it changes nothing on the bill. Nobody signs off
  what they did (403 `OWN_ACTION`; owners may, recorded `own`); a sync problem must be fixed first (409 `SYNC_NOT_FIXED`).
- **HQ Live shifts** (`/shifts`, `routes/live-shifts.ts`, `GET /businesses/:id/live-shifts`): `shifts:manage` (it shows an
  uncounted drawer's expected cash, like the X report), by scope. Open drawers now, which can be closed from here (below); past shifts by the trading day they closed.
- **Cash control** (`docs/phase-10-plan.md` part 3; pos-core `cash-control.ts`, `@tably/domain` `cash-control.ts` / `payment-checks.ts` / `hq-close.ts`, API `routes/cash-control.ts` + `cash/`, Relay `cash-control.ts` + `hq-closes.ts`, till
  `cashier.tsx`): **one open drawer per location, never one per cashier** (the owner's decision).
  - **Cashier screen** (`GET /locations/:id/cashier`, `shifts:cashier`): totals are `null` in the answer until `totals=1` (Show). Its figures are `shiftReport`'s.
  - **Old drawer**: opened on an earlier trading day (`drawerDay`, `isOldDrawer`) = 409 `OLD_SHIFT_OPEN` for new orders. **A new way to open a bill must call `assertNewOrders`** (API `cash/control.ts`, Relay `cash-control.ts`); bills already open go on. A tablet
    cut off from its Relay only warns and takes orders (`openLocal`): nobody could close the drawer; the Relay takes what it queued.
  - **Closing from HQ** (`POST /shifts/:id/close-from-hq`, `shifts:manage`, a reason): carries `seen`, what the person saw; anything else is 409 `DRAWER_CHANGED`. In the cloud `postDrawerClose` as on the till. **At a Relay location the cloud only asks**
    (`hq_shift_closes`, 202, handed over in the batch answer, 5 minutes); the Relay closes its own drawer once by id, and its `shift.closed` (`hqCloseId`) closes it in the cloud and posts. Never close a Relay's drawer in the cloud.
  - **Checking payments** (`locations.check_payments`, off, HQ `/locations/:id/bills`): `payments.to_check` is set when a payment is taken by somebody without `payments:confirm` (`waitsForCheck`; **a new way to pay must set it**); answers are
    `payment_checks` (insert-only, one confirmation ends it), never one's own (403 `OWN_PAYMENT`). It changes no payment, bill or entry.

- **Kitchen and waiter** (`docs/phase-10-plan.md` part 4; pos-core `kitchen.ts`, `@tably/domain` `kitchen-states.ts`, API `kitchen/states.ts` + `routes/kitchen-waiter.ts`, Relay `kitchen-states.ts` + `kitchen-waiter.ts` +
  `failed-prints.ts`, till `kitchen-feed.ts` + `kitchen-alerts.tsx` + `failed-prints.tsx`): how far an item is stands in `order_lines.kitchen`, **beside** `status`, which money and stock go by. **Nothing said there raises `orders.version`, posts or takes
  stock.** Screens read it with `kitchenStateOf(line)`, never the columns' times.
  - A ticket is done when nothing on it is left to make. **Whatever voids, moves or cuts a sent line calls `settleTickets`** after it. Every tap carries `from`, what the screen showed: when that is no longer so, nothing changes.
  - **Done is not bumped**: `bumped_at` stands beside `status` / `done_at`, which keep their meaning (waiter alerts, guests' mails, times and the live floor go by them). A done ticket stays on the kitchen screen until it is bumped, or all of it is served, voided or
    cancelled, at most `BUMP_WAIT_HOURS` (pos-core `waitsForBump`, `canRecall`; read, nothing extra is written). An undo clears the bump. `bumpedAtOf`: a done ticket from an older Relay, which does not send the field, counts as bumped.
  - "Can't make this" (`ask`) only asks. `POST /orders/:id/lines/:lineId/void { askId }` is the ordinary void on the kitchen's word instead of a PIN, for that item, while the question is open (`askForVoid`). A paid bill needs a refund, which closes the question.
  - The till polls `GET /locations/:id/kitchen-alerts` every 5 s: the server lists every bill of the trading day, `alertsFor` decides whose alert it is, `withKitchen` takes over the kitchen's side of an open order and nothing else.
  - Failed prints: `GET /locations/:id/failed-prints`, `POST .../retry { ids }` (Relay only, today's, `pos:use`); taken off the list and queued again in one `Store.write`, so two tills print once. The cloud answers `failedPrints: null`.

## Kitchen display (slice 4)

- `apps/kds` is a paired device of kind `kds` (no staff sign-in); dev builds default to the seeded `dev-kds-token`.
  It is always dark and polls `GET /kds/board` every 5 s (the Relay will push in phase 2).
- API (`apps/api/src/routes/kitchen.ts`, kds devices only, else 403 `NOT_A_KITCHEN_DISPLAY`): `GET /kds/board` (`tickets` to make and `toBump`, finished and not bumped, of
  non-void orders, oldest first, plus today's finished count, average ticket time and `numbers` for the start page), `POST /kds/tickets/:id/steps` (several items in one tap, all or none), `POST
/kds/tickets/:id/bump` (idempotent; `{ ready: true }` only when all is ready, 409 `NOT_READY`; without it, from a screen of before, everything left becomes ready too), `POST
/kds/tickets/:id/lines/:lineId/state|cant-make|cant-make/withdraw`, `POST /kds/recall` (the ticket bumped last, its items still ready), `GET /kds/items` and
  `PUT /kds/items/:id/availability` (86 an item: a location override, so the POS menu drops it at once).
- **One board for both apps** (`packages/ui/src/kitchen/`, imported as `@tably/ui/kitchen`): rules (`board.ts`), cards, lanes, dialogs, station cards, `useKitchen(server)` (reading, taps in turn, what shows at once) and
  `KitchenView`. **A change to the kitchen's board is made there and nowhere else.** `apps/kds` keeps pairing, its header and "Relay offline"; HQ its pages, `lib/kitchen-client.ts` (the `KitchenServer` behind `POST /kitchen/tap`) and what only HQ shows.
- **Three lanes** (`docs/design/15 kitchen and terminal/`; `laneOf` in `board.ts`, `lanes.tsx`): Start cooking, Cooking (also a ticket that waits for the waiter), Finish, one button each; one lane with tabs where three do not fit (by the room there is, a container query). The
  timer of a finished ticket stands still at what it took. APPROACHING from `KITCHEN_WARN_MINUTES` (10), OVER TARGET from `KITCHEN_LATE_MINUTES` (15), in words too. A tap shows at once (`withSteps`), then the
  server's answer. The screen keeps its station (`localStorage`; none yet = the start page, `stations.tsx`) and says when tickets without a station wait.
  Tickets of an earlier trading day (`olderTicketIds`, `byDay`) stand at the end of their lane with their day, and are in none of the numbers.
- **HQ Kitchen** (`docs/design/kitchen/`; HQ `/kitchen/orders`, `/kitchen/display`, `/kitchen` = stations, all `pos:use`, one location; API `routes/hq-kitchen.ts` + `kitchen/board.ts`, which the kitchen screen uses too; `@tably/domain`
  `hq-kitchen.ts`): the same board, tickets, `from`, bump and rules (pos-core `hqItems`, `bumpTicket`) as the kitchen screen, done by somebody signed in to HQ (`useHqKitchen`). `/kitchen/orders` is the compact list, `/kitchen` the start page's station
  cards with HQ's figures, what needs attention ("Mark served") and "Back on" (`apps/hq/app/lib/kitchen.ts`). They read `/kitchen/board` every 5 s while in view. Selling out (86, "Mark as sold out", "Back on") needs `menu:manage`.
  - **No button that cannot work**: none for tickets while the Relay is away or too old (`closedBecause`, with how old the picture is) or the organisation is read-only.
  - **At a Relay location the cloud only asks** (202, `hq_kitchen_commands`, `kitchen/hq-commands.ts`): handed over in the batch answer for 60 s, done once by id on the Relay (`apps/relay/src/hq-kitchen.ts`), whose own event changes the ticket here.
    One waiting tap per ticket (409 `ASKED`), `RELAY_OFFLINE`, `RELAY_TOO_OLD` (before 0.1.11, `HQ_KITCHEN_RELAY_VERSION`). While a page is open (`relay_streams.kitchen_watched_at`) the Relay syncs every 2 s.

## Inventory and purchasing (phase 4)

- Plan and decisions: `docs/phase-4-plan.md` (stock is cloud-owned, weighted average cost, deduct on payment, slices 0-8).
  Designs: `docs/design/04 inventory/` (generator in `tools/`, entries in `docs/design-map.md`).
- **Quantities are integer milli base units** (`qty_milli`: 1 500 g = 1_500_000) of `g`, `ml` or `each`; US units (lb, oz,
  gal, fl oz) are only typed or shown. `@tably/domain` `quantity.ts`: `parseQuantity("2 lb", "g")` (BigInt, half-even),
  `formatQuantity` ("1.8 kg"), `milliToDecimal`, `purchaseToBaseMilli`.
- **Catalogue** (slice 1, tenant tables, business level): `stock_items` (category food / beverage / packaging decides the
  inventory and cost-of-sales accounts 1200-1220 / 5000-5020; `base_unit`; `par_milli`; `area` = storage area as free text, groups the count sheet; `is_prepared` = made in house),
  `stock_item_units` (purchase units: `factor_milli` = milli base units in one; one default per item), `suppliers`
  (`payment_terms_days`, `expense_only` = cleaning supplies, bills only, sells no stock), `supplier_items` (which supplier
  sells which item in which unit at `last_price_minor`). API in `routes/stock.ts`: `GET /businesses/:id/stock-items|suppliers`
  (`inventory:view`, any scope reaching the business), writes need `inventory:manage` **business-wide** (like the menu).
  A unit a supplier sells can be renamed but not resized or removed (409 `UNIT_IN_USE`); the base unit is locked once an item
  has purchase units (409 `BASE_UNIT_LOCKED`). There is no delete: items and suppliers are archived (`is_active`).
  `category` is shown as **Type** (it decides the accounts); the storage `area` is the text the items carry: HQ lists the names in use, and
  saving one spelled in another case joins it (`spelledArea`). `max_milli`: more on hand is "Over maximum" (`isOverMaximum`).
  A type cannot change while the item has stock value (409 `TYPE_LOCKED`: the value is on the old type's account).
- **Categories** (`routes/stock-categories.ts`, `stock/categories.ts`, HQ `/inventory/categories`): the business's own groups, `stock_categories`, one or none per item
  (`stock_items.category_id`; none = "No category", always counted). They move no money and no stock. Reading is `inventory:view`; adding, renaming, archiving
  and moving items `inventory:categories` for the whole business, also for a new name typed on the item form. One with active items is not archived (409
  `CATEGORY_IN_USE`: `POST /stock-categories/:id/move-items` with `archive`, which is also how two become one). Who did what: `stock_category_changes`
  (insert-only). The old text column `own_category` is neither read nor written; it is dropped in a later release.
- **Storage places inside a venue** (`routes/storage-places.ts`, `stock/places.ts`, `@tably/domain` `storage-places.ts`, HQ `/inventory/places`): "Main store", a kitchen,
  a bar (`storage_places`, kind `store` / `kitchen`, archived never deleted). **Quantity per place, value and average cost per venue** (`stock_levels`
  stays the one level; a place's value is worked out, `splitValueByPlace`), so a move (`stock_place_moves`, kinds `place_out` / `place_in`) posts nothing.
  Triggers keep it: a new venue gets its "Main store", a movement without `place_id` goes to the place marked `is_receiving`, each movement is added to
  `stock_place_levels`; the hourly check compares (`places_vs_level`). **Every stock change names a place** (`chosenPlace(tx, locationId, placeId?)`):
  deliveries, waste, transfers, credit notes `is_receiving` unless chosen; a sale its line's station's place (`station_places`, per venue), else
  `is_sales_default`; what comes back after a refund or a re-run goes where the sale took it (`backTo`, `recordOverPlaces`), never more than is still out.
  A sale may take a place below zero; people cannot (`assertHeld`). One regular count may be open per place. `inventory:places` (own venue is enough)
  changes places, `inventory:receive` moves stock. History: `storage_place_changes`.
- **Inventory method** (`businesses.inventory_method`, `routes/inventory-method.ts`, `stock/costing.ts`, `audit.ts`, `method-change.ts`, HQ
  `/settings/inventory-method`, `inventory:method`: owners only; `docs/phase-8-plan.md` §9): when food cost is booked. `recipe` = with each sale (default),
  `simple` = when stock goes from a store place to a kitchen, `audit` = with a full count (every active place of a venue closed for one day). A level and a
  movement have `valued_milli` = the quantity their value is of (null = all of it); average cost = value / valued quantity; stock value = 1200 + 1210 + 1220 in
  all three. **Whatever changes stock first calls `costingOf(tx, businessId)`** (it holds the method still) and asks it: `use`, `wasteFrom`, `stockIn`, `putBack`,
  `quantityOnly`, never `receive` / `issue` on a level by itself. A change starts on the first of a coming month and applies by itself
  (`applyDueMethodChanges`: every 5 min and after each closing) once all is closed, sent and unlocked, else `missed` after 7 days. Sales, re-runs and closings of
  days before it take nothing (`counted_already`, 409 `BEFORE_METHOD_CHANGE`). `test/inventory-method.test.ts` has one week worked out by hand for each method:
  **extend it with a new kind of stock movement**.
- **Inventory dashboard** (`routes/inventory-dashboard.ts`, `@tably/domain` `inventory-dashboard.ts`, HQ `/inventory/dashboard`, `inventory:dashboard`): one venue. **It has no
  sums of its own**: it calls what its pages use (`loadStoragePlaces`, `loadStockCategories`, `isLow`, `loadAttention`, `loadBills`, `orderSummaries`; `openOrders`
  is shared with the orders page), and its test compares every figure with that page's API. A new figure needs the same.
- **Daily closing** (`routes/stock-closings.ts`, `stock/closings.ts`, `@tably/domain` `stock-closings.ts`, HQ `/inventory/closing`, `inventory:closing`): a regular count
  with a `closing_day`, one per place and trading day (`POST /locations/:id/closings` answers the one there is). It is compared with what the place held **by when
  things happened** (`placeHeldAt`, up to its submission or the end of its day), again at posting; dated its day (locked month: 409 `PERIOD_LOCKED`). Refused
  once the place was counted later (`COUNTED_SINCE`: the difference would be booked twice). `SALES_MISSING` while the Relay is behind (`relaysBehind`,
  `relay/behind.ts`) unless `salesMayBeMissing`. `POST /stock-counts/:id/cancel` ends any regular count not posted: status `cancelled`, so **"open" is
  `in ('open', 'counted')`, never `<> 'posted'`**.
- **Opening stock with a new item** (`opening` in `POST /businesses/:id/stock-items`: location, quantity, total value; `inventory:manage` **and**
  `inventory:count`): posted in the transaction that adds the item (`opening` movement source `stock_item`, `itemOpeningEntry` source
  `stock_item_opening`: Dr 1200-1220, Cr 3900 through `ledger.openingEquity`). The form makes the item's `id`: sent twice, it is added once
  (409 `ITEM_EXISTS` when something else is in it).
- Permissions `inventory:view`, `inventory:manage`, `inventory:receive`, `inventory:count`: managers have all four by default
  (re-run `pnpm db:seed` on dev databases). Migration 0037 adds 1220, 5020, 6300 (and any of the plan's other accounts a
  chart lacks) to existing businesses; `US_HOSPITALITY_CHART` has them for new ones. `seedDemoStock` adds 16 stock items
  and 7 suppliers to a demo business that has none.
- HQ: `/inventory` (stock items, filters, new item dialog), `/inventory/:id` (details, purchase units, suppliers),
  `/purchasing/suppliers` (list and detail with the items they sell and editable prices). Quantities are typed as text
  ("25 kg", "50 lb") and read with `readQuantity` (`lib/quantity.ts`).
- **Stock ledger** (slice 2): `@tably/stock` (pure, `StockError`): `receive`, `issue`, `adjustTo` on a `StockLevel`
  (`qtyMilli`, `valueMinor`) return the new level and the signed movement. Weighted average cost; an issue that empties the
  stock takes exactly the value left; stock may go negative (a sale is never refused) and issuing from `<= 0` takes no
  value; a receipt into a deficit keeps its whole value (the cost of the shortfall moves to cost of sales in slice 5).
  Tables: `stock_levels` (cache of the movements, PK location + item), `stock_movements` (**insert-only**: no UPDATE/DELETE
  for `tably_app`, trigger for the owner; unique per location, item, `source_type`, `source_id`), `stock_counts` +
  `stock_count_lines` (posted ones cannot change; one open and one posted first count per location, partial unique
  indexes). `apps/api/src/stock/levels.ts`: `lockLevel` + `recordStep` write a movement and its level in the caller's
  transaction; `reconcileStock(tx, businessId)` checks the two invariants (levels = movements; per inventory account
  1200 / 1210 / 1220 the stock value = the journal balance) and returns the differences. `openingStockEntry()` in
  `@tably/ledger` (source `stock_opening`, id = the count).
- **First count** (`routes/stock-counts.ts`): `POST /locations/:id/stock-counts {kind:'first'}` (`inventory:count`; answers the
  one in progress; 409 `FIRST_COUNT_DONE` once posted), `PUT /stock-counts/:id/lines` (counted quantity and the **total value**
  in cents; HQ turns a typed cost per kg / L / each into it with `valueAtUnitCost`), `POST /stock-counts/:id/post`
  (needs `inventory:manage` too; every active item must be counted, 409 `UNCOUNTED_ITEMS`, and every counted item costed, 409
  `MISSING_COST`). It **sets** the stock to what was counted (`setTo`), whatever deliveries put there before, and books only the
  difference per item: more credits **3900 Opening Balance Equity** (3000 before 2026-12-26), less debits cost of sales (`openingStockEntry`; `opening` movements dated the trading day). Also `GET /locations/:id/stock-levels`,
  `GET /locations/:id/stock-items/:itemId/movements`, `GET /locations/:id/stock-counts`, `GET /stock-counts/:id`. Once an item
  has a movement its base unit is locked. HQ: `/inventory` shows on hand, average cost and value for the selected location,
  `/inventory/:id` its movements, `/inventory/counts` and `/inventory/counts/:id` (type "1.8 kg"; a bare number is kg / L / each).
- **Purchasing** (slice 3, `routes/purchasing.ts`, tenant tables at location level): `purchase_orders` (number per location, status
  draft / sent / part_received / received / cancelled; lines editable only while a draft, trigger) + `purchase_order_lines` (quantity in
  **purchase units, milli**: 20 bags = 20_000; price in cents per unit; `lineTotalMinor` half-even), `goods_receipts` +
  `goods_receipt_lines`, `supplier_bills`, `supplier_payments` (all four **insert-only**: no UPDATE/DELETE for `tably_app`, trigger for
  the owner). Permissions: `inventory:manage` drafts, sends, cancels, closes, pays and enters bills; `inventory:receive` receives
  (location scope is enough); `inventory:view` reads. API: `GET|POST /locations/:id/purchase-orders`, `GET|PUT /purchase-orders/:id`
  (PUT = draft only), `POST /purchase-orders/:id/send|cancel|close|receive`, `GET|POST /locations/:id/supplier-bills` (POST = a bill for
  an expense, default 6300), `GET /supplier-bills/:id`, `POST /supplier-bills/:id/payments`, `GET /businesses/:id/supplier-balances`.
  **Receiving** (`POST .../receive`: lines with received quantity and the price on the delivery note, `extraMinor` = sales tax and
  delivery, `complete`): tax and delivery are **part of the cost**, spread over the lines with `spreadExtra` (`allocate`), so stock
  value = what is owed to the cent; one `receipt` movement per item (source `goods_receipt`), `goodsReceiptEntry` (Dr 1200 / 1210 / 1220,
  Cr 2300) in the same transaction, a bill due after the supplier's terms, `supplier_items.last_price_minor` updated; partial,
  short and over deliveries are fine (status part_received until everything arrived or `complete`); a delivery price 5% or more
  from the last one (`PRICE_JUMP_PPM`) is returned as `priceJumps` and warned about on the HQ screen. **Paying** a bill: `bank` (Dr 2300, Cr 1100)
  or `cash` from the open, uncounted drawer (409 `NO_OPEN_SHIFT` / `DRAWER_COUNTED` / `NOT_ENOUGH_CASH`; not on a Relay location,
  `RELAY_OWNED`): it adds a `cash_movements` paid-out row so the drawer count sees it, but the entry is `supplierPaymentEntry`
  (Dr 2300, Cr 1000), not the usual 6200 paid-out expense. Bills are insert-only, so payments of one bill queue on a transaction
  advisory lock, not `FOR UPDATE`. **Sent twice, booked once**: a delivery, bill, payment or credit note carries the form's `id` (HQ `useRecordId`); the
  same again answers the first result (200), other content is 409 `DELIVERY_EXISTS` / `BILL_EXISTS` / `PAYMENT_EXISTS` / `CREDIT_EXISTS`. HQ: `/purchasing` (orders, filters, stat tiles), `/purchasing/new`, `/purchasing/:id` (print, copy
  text, send, cancel, close), `/purchasing/:id/edit`, `/purchasing/:id/receive` (steppers, price warning), `/purchasing/bills` (pay,
  bill for supplies). Ledger: `goodsReceiptEntry`, `supplierBillEntry`, `supplierPaymentEntry`.
- **Supplier bills in lines** (phase 8 slice 1, `docs/phase-8-plan.md` §4.2; maths in `@tably/domain` `bill-lines.ts`): a bill typed by hand has
  `supplier_bill_lines` (insert-only; description, account, quantity, unit price, discount % or $, tax %, total). `workOutBillLine` is the one place a line
  is worked out (form and API); the tax may be typed over by 5 cents. The lines must equal `invoiceTotalMinor` (400 `TOTAL_MISMATCH`), and a deferred trigger
  checks `line_count` and the sum. Accounts: only `isDrawerExpenseAccount` ones and equipment (purpose `asset_cost`) (400 `NOT_AN_EXPENSE_ACCOUNT`; `GET /locations/:id/bill-accounts`):
  **stock comes in through purchase orders only**. A credit note names its line (`billLineId`, 400 `LINE_REQUIRED`, 409 `MORE_THAN_LINE`) and goes to that
  line's account. **`line_count` 0** = goods (lines read from `goods_receipt_lines`) or a bill from before (one line, made on read, `id: null`): nothing is
  written into old bills. The one-line request of the old HQ is still taken for one release. `GET /supplier-bills/:id` = `{ bill, books }`, `books` only with
  `finance:view` for all locations. HQ `/purchasing/bills/new`, `/purchasing/bills/:id`.
- **Suppliers against 2300** (`finance/payables.ts` `suppliersAgainstBooks`): owed on bills + typed by hand (manual entries stay allowed there) = the
  account; three figures on `/purchasing/suppliers` for people with the books, `supplier_debt_vs_ledger` in the hourly check. Debts name their account under the
  business's own name (`namedAccount`, `AccountName`): 2300 on suppliers, 1050 on customers and guest credit.
- **Supplier bills by age** (`finance/debts.ts`, `@tably/domain` `supplier-aging.ts`, HQ `/reports/supplier-aging`, `reports:supplier_aging`, by scope, plan `inventory`):
  unpaid on any day (`asOf`) in five groups by due date, and the payments and credit notes of a range. A credit note's day is its entry's
  (`CREDIT_NOTE_DAY`). `suppliersAgainstBooks(tx, businessId, upTo?)` compares with 2300, for people with the books of all locations only.
- **Recipes** (slice 4, `routes/recipes.ts`, tenant tables at business level, **insert-only versions**): `recipes` (exactly one of
  `menu_item_id` / `modifier_option_id` / `stock_item_id` = a prepared item's sub-recipe; `valid_from` timestamp, default now;
  `yield_milli`: portions in milli for menu items and options, base units for a prepared item) + `recipe_lines` (stock item,
  `qty_milli`, `waste_ppm` on top: 125 g at 3% takes 128.75 g). A change is a new version; a sale uses the version in force
  at its time. `@tably/stock` `explode(parts, lookup)` expands prepared items through their yields with exact fractions and
  rounds each stock item once (`RECIPE_CYCLE`, `RECIPE_TOO_DEEP` past `MAX_RECIPE_DEPTH` 5), `recipeCost` prices it and
  reports items without a cost (`missing`), never guessing. `apps/api/src/stock/recipes.ts`: `loadRecipeBook` (every version
  of a business in memory: `at(kind, id, time)`, `subRecipesAt(time)`), `loadCosts` (average cost at the location, else the
  last supplier price). API: `GET /businesses/:id/recipes/:kind/:id?locationId=` (versions, cost, modifier options, unit costs),
  `GET /businesses/:id/recipe-costs?locationId=`, `POST /businesses/:id/recipes` (`inventory:manage` business-wide; archived
  ingredients 409 `ITEM_ARCHIVED`, plain stock items as a target 400 `NOT_PREPARED`). Removing a modifier option that has a
  recipe archives it instead. `StockError` is answered like `AppError`. HQ: `/recipes/:kind/:id` (design `recipe`), cost and
  margin on the menu item cards, a Recipe button on prepared stock items.
- **Deduction on sale** (slice 5, `apps/api/src/stock/deduct.ts`): `deductForSale` runs right after `postSale`, in the payment route
  and in `relay/apply.ts` (`payment.captured` that pays the bill), **in a savepoint**: every non-void line's menu item recipe
  and its options' recipes **in force at the sale's time** (`occurredAt`, the tablet's time for Relay sales), exploded; one
  `sale` movement per stock item (source `sale`, id = order) and one `stockSaleEntry` (Dr 5000 / 5010 / 5020, Cr 1200 / 1210 /
  1220, source `stock_sale`) dated the sale's trading day. **Only once the location's first count is posted** (inventory goes
  live then). A failure rolls back the savepoint and records a `failed` issue: the sale always stands, a Relay event is never
  quarantined for stock. `stock_deduction_issues` (insert-only): `no_recipe`, `item_archived` (the rest still deducts),
  `failed`. A replayed sale finds its movements or issues and does nothing. Refunds do not restock. A delivery into negative
  stock moves the cost of what was sold before it arrived to cost of sales (`settleShortfall`: a `sale` movement of value
  only, source `sale_shortfall`, entry `stock_shortfall`, id = the receipt). `GET /locations/:id/stock-attention?days=7`;
  HQ `/inventory/attention` (design `needs-attention`). Drills: `relay-sync.test.ts` > "stock deduction from Relay sales".
- **Waste and transfers** (slice 6, `routes/stock-waste.ts`, both **insert-only** tenant tables, both need the location's first count,
  409 `INVENTORY_NOT_LIVE`; `inventory:receive`, location scope): `stock_waste` (reason spoiled / dropped / overproduced /
  staff_meal / other, `WASTE_REASONS`): a `waste` movement at the average cost (source `stock_waste`) and `wasteEntry` (Dr 5100,
  Cr 1200 / 1210 / 1220) dated the trading day; waste may take stock below zero (it then costs nothing). `stock_transfers` between two
  locations of one business: `transfer_out` + `transfer_in` with the same value (source `stock_transfer`), no journal entry (one chart);
  more than the sender holds is 409 `NOT_ENOUGH_STOCK`; a receiver below zero settles the shortfall like a delivery. API:
  `GET|POST /locations/:id/stock-waste`, `GET|POST /locations/:id/stock-transfers`. HQ: `/inventory/waste` (design `waste`: list,
  Log waste dialog with item search, average cost and the posting), Transfer button on `/inventory/:id`.
- **Regular counts and corrections** (slice 7): `POST /locations/:id/stock-counts {kind:'regular', area?|category?}` (one open per
  location, needs the first count), lines as before (quantities only), `POST /stock-counts/:id/submit` (`blankAsZero`; freezes
  `expected_milli`; until then every response hides expected values: a **blind count**), `POST /stock-counts/:id/recount` (chosen
  lines reopen; needs `inventory:manage` or approval), `GET /stock-counts/:id/approvers`, `POST /stock-counts/:id/post` (applies
  counted − expected: `count_gain` / `count_loss` movements, `countAdjustmentEntry`; a net loss over `COUNT_TOLERANCE_MINOR` $150
  needs `inventory:manage` or a manager PIN, 403 `APPROVAL_REQUIRED`). `@tably/stock` `adjustBy` and `giveBack`.
  `routes/stock-corrections.ts`: `GET /locations/:id/refunded-sales`, `POST /orders/:id/stock-returns` (refunded orders only, at the
  value the sale took, `stockReturnEntry`), `GET|POST /locations/:id/deduction-runs` (re-run with today's recipes, ≤ 31 days,
  `correction` movements source `sale_rerun`, `deductionRerunEntry`). Credit notes: `POST /supplier-bills/:id/credits` (one item on a
  goods bill, sent back at book value or an allowance; expense bills credit their expense account; `supplierCreditEntry`);
  bills carry `creditedMinor` and `credits`. Tables `stock_returns`, `supplier_credits`, `stock_deduction_runs` (insert-only).
  HQ: `/inventory/counts/:id` (designs `count-blind` / `count-review`), re-run and returns on `/inventory/attention`, Credit on
  `/purchasing/bills`.
- **Reports and reconciliation** (slice 8, `routes/stock-reports.ts`): `GET /locations/:id/inventory-report?range=7d|30d|count`
  (`inventory:view`; per item opening, received, transfers, sold = theoretical, waste, count, on hand and their values;
  actual = sold + waste + count; net sales from the ledger's revenue accounts; waste by reason; price changes between
  deliveries; `@tably/domain` `stock-reports.ts`). `stock_reconciliations` (insert-only): the hourly BullMQ job
  (`queues.ts`, `reconcileEveryBusiness` in `stock/reconcile-job.ts`) and `POST /locations/:id/stock-reconciliations`
  (`inventory:manage`) store `reconcileStock`'s result; `GET /locations/:id/stock-reconciliation` gives the latest. HQ:
  `/reports/inventory` (Reports in the sidebar; tabs Stock value, Usage, Theoretical vs actual, Waste, Price changes;
  CSV from `/reports/inventory/export`; helpers in `lib/reports.ts`), `StockNotice` on `/inventory` and the reports.
- **Lists and spend** (`routes/stock-lists.ts`): `GET /businesses/:id/stock-transfers|recipe-changes|purchasing-spend`, `GET
/locations/:id/items-without-cost` (`inventory:view`, plan `inventory`). HQ `/inventory/transfers`, `/recipes/changes`, `/reports/purchasing`,
  `/reports/items-without-cost`. Spend = goods received with their tax and delivery, plus bills for expenses, less credit notes.
- Not built yet: the stock-out list in the Relay snapshot (optional in the plan).

## Reports and finance (phase 5)

- Plan and decisions: `docs/phase-5-plan.md` (money reports read the ledger, the rest reads operations; slices 0-8).
  Designs: `docs/design/05 finance/` (generator in `tools/`, entries in `docs/design-map.md`).
- **A sale belongs to the day its sale entry is dated** (`journal_entries` source `order`; a refund: its `refund` entry), so
  reports add up to the books for the same days (invariant 2). pos-core `salesTotals` (shared with the X / Z report) and
  `salesSummary` (`sales.ts`): net, tax and tips after refunds, by day, hour paid (location time) and menu category.
- API (`routes/reports.ts`, `reports/sales.ts`): `GET /businesses/:id/sales-summary?from&to&locationId&compare`
  (`reports:read`, follows the member's scope: a location manager sees their location only; `MAX_REPORT_DAYS` 366;
  previous period, `ledger` and `matchesLedger`). The hourly reconciliation also runs `reconcileSales` (last 7 trading
  days per location, problem `sales_vs_ledger`). `report_favourites` (per membership): `GET /me/report-favourites`,
  `PUT|DELETE /me/report-favourites/:key`; keys and the hub's cards are `REPORTS` in `@tably/domain` (`report-schemas.ts`).
- **Rollups** (slice 2): `daily_sales_rollups` (one per location and trading day: summary, items, staff; `entries` = the
  number of sale + refund entries it was built from). A different count = stale: `loadRollups` rebuilds stale days on
  read, the BullMQ `sales-rollup` job (every 5 min, `rollStaleDays`, `sales_rollup_targets()`) keeps them warm. Reports
  add rollups up (`mergeSummaries`, `mergeItems`, `mergeStaff`); `freshSalesSummary` skips them (invariant 3 compares).
  `GET /businesses/:id/sales-items` (mix, cost each from today's recipe via `menuItemCosts`, margin, `menuEngineering`
  class) and `/sales-staff` (by who opened the order; tips by who took the payment).
- **Sections and modifiers** (`GET /businesses/:id/sales-sections|sales-modifiers`, `sectionSales` / `modifierSales` in `reports/sales.ts`):
  on demand from sale and refund entries, so sections add up to the sales summary. A section is `orders.table_area`,
  saved when the order is made (or moved): moving or renaming a table changes no past sale.
- **Operations reports** (slice 3, `routes/operations-reports.ts`, maths in `@tably/domain` `operations-reports.ts`):
  `GET /businesses/:id/kitchen-times|covers|voids-refunds`, on demand from tickets, orders, voided lines and refunds
  (each by its own trading day). HQ `/reports/operations`, `/kitchen`, `/voids`, CSV at `/reports/operations/export/:report`.
- **Finance** (slice 4, `routes/finance.ts`): `finance:view` / `finance:manage`, **business-wide only** (and `finance:approve`, `finance:edit_posted`, `finance:delete_posted`, slice 5; `finance:close`, slice 8; `finance:cash_flow`, `finance:transfer`, phase 9); owners and the
  **bookkeeper** role (all but `finance:delete_posted`, + `reports:read`; only `finance:manage` may grant it). `accounts.report_group`, `accounts.is_system`
  (`SYSTEM_ACCOUNT_CODES` 1010, 1020, 1050, 1200-1220, 2200: no rename, archive or manual lines); starter-chart codes are never
  archived (Tably posts to them by code); archive needs a zero balance and no category / open order using it. A trigger
  keeps code, type and system accounts; `tably_app` cannot DELETE accounts. API: `/businesses/:id/accounts|journal|
general-ledger|trial-balance`, `PATCH /accounts/:id`, `GET /journal-entries/:id` (source label from its record).
  Entries are numbered per business, gapless (`journal_entries.entry_no`, null until commit: a deferred trigger takes
  the next number from `journal_counters`, whatever the insert says; a rolled-back entry takes none): `journalRef(no)` =
  `JE-000123`, search with `journalNoOf`. Code that forces deferred checks inside a savepoint uses
  `BALANCE_CHECKS_NOW` / `BALANCE_CHECKS_DEFERRED` (the two balance triggers by name, never `all`), so numbering stays
  at commit. Ledger maths: `balancesNewestFirst`, `netTrialBalance`.
  HQ `/finance/accounts|journal|journal/:id|ledger|trial-balance`, CSV at `/finance/export/:report` (`lib/finance.ts`,
  `.server.ts`, `FinanceBar`).
- **Manual entries** (slice 5, `routes/manual-entries.ts`): `manual_entry_requests` (tenant table; lines as typed in JSON,
  status draft / pending / posted / rejected / withdrawn moves forward only, content changes only as a draft, no DELETE;
  the row is the audit: who typed and who decided). `finance:manage` types, edits drafts, submits and withdraws;
  it posts at once, **whatever the amount** (no second approver since 2026-12-26). Requests still `pending` from the old $500 rule never post
  by themselves: `finance:approve` approves or rejects them, also whoever typed them. Ledger `manualEntry` / `manualEntryProblem` (source `manual`, id = the
  request; never a system account, `SYSTEM_ACCOUNT`); optional automatic reversal on a later day. HQ `/finance/journal/new`
  (`?draft=`), `/finance/manual/:id`; the form is `JournalForm`. Location is per entry, not per line.
- **Change and Delete for posted manual entries** (`POST /journal-entries/:id/change|delete`, a reason each; they replaced Reverse): never an UPDATE of a
  posted row. Delete posts the opposite, Change the opposite and a corrected entry, in one transaction. `finance:edit_posted` (Owner, Bookkeeper) and
  `finance:delete_posted` (Owner), each with `finance:view` and the whole business. **The opposite of the entry's automatic reversal posts too**, on that
  one's day or the opposite's when later, so no day has anything left over. Dated the entry's own day by default, never before (400 `BAD_DATE`), never in a
  locked month. Once (409 `ALREADY_CANCELLED`; the request row is locked, unique index), and only entries typed by hand (409 `NOT_MANUAL`). Kept on the
  requests: `cancels` (`change` / `delete`, on the `reversal`; `note` = the reason) and `corrects_entry_id`. The journal page leaves cancelled entries and
  what cancels them out (`hideCancelled`, `?cancelled=1` shows them); **the API's default, exports, the ledger and every total have them**.
- **Statements** (slice 6, `routes/statements.ts`, maths in `@tably/ledger` `statements.ts`): `GET
/businesses/:id/profit-loss?from&to&locationId&compare&by` and `/balance-sheet?asOf&compareTo` (`finance:view`). Layout by
  account code (4 / 5 / 6-7 / 8-9), `report_group` merges accounts into one line. No year-end entry: earlier years'
  "Retained earnings" and "Current year result" are computed from `businesses.fiscal_year_start_month`. HQ
  `/finance/profit-loss|balance-sheet` (`StatementTable`, `lib/statements.ts`).
- **Cash flow** (`routes/cash-flow.ts`, `finance/cash-flow.ts`, `@tably/ledger` `cash-flow.ts`, `@tably/domain` `cash-flow.ts`; HQ `/finance/cash-flow`, `/line`;
  `finance:cash_flow`, whole business): direct method, read from the journal: each line is the account on the other side of the cash. Cash = 1000,
  1010 (on its own line), 1020, 1100 and assets marked `accounts.cash_flow = 'cash'`; `cashFlowKindOf` decides. 1050 is two lines by the entry's source (`:charged` for
  `order` / `refund`, else `:paid`). Marking an account changes past statements, never the books; the built-in cash and system accounts are fixed (409
  `ACCOUNT_LOCKED`). Who changed an account: `account_changes` (insert-only), `GET /accounts/:id/changes`.
- **Balance transfers** (`POST /businesses/:id/transfers`, `@tably/ledger` `transfer.ts`, HQ `/finance/transfer`, `finance:transfer`): a manual entry with
  `manual_entry_requests.form = 'transfer'`, so Change and Delete work as for the others. Balance sheet accounts of one type, never `NO_TRANSFER_CODES` or one with a `purpose` (accounts a
  record stands behind: **a new account of that kind joins the list**). The balances seen go back with the form (409 `BALANCES_CHANGED`); same id = posted once
  (409 `TRANSFER_EXISTS`). It holds its accounts and gives up after 0.4 s (409 `BOOKS_BUSY`), so a sale never loses to it.
- **Bank and clearing** (slice 7, `routes/bank.ts`, reads in `finance/bank.ts`, builders in `@tably/ledger` `bank.ts`): closing a
  drawer moves its takings (count less float) 1000 → **1020 Cash in transit** (`postDrawerClose`, source `shift_takings`). A drawer
  that ends below its float takes from 1020 only what waits there and stays short in 1000, made good by the next close (`drawerHandover`); a
  deposit takes them 1020 → 1100, a card payout clears 1010 → 1100 + **6400** fees (per location). `bank_deposits`,
  `card_settlements`, `tax_payments`, `tip_payouts` never change; a mistake is undone (`POST /<record>/:id/undo`, entry
  reversed, `undone_*` set once). 409 `MORE_THAN_HELD`. Everything queues on `lockBank`. Tips are owed to who took the payment
  (`earnedTips`), paid from the open drawer (`payFromDrawer`, `drawer.ts`) or the bank. Statements are matched by ticking lines
  of 1100. HQ `/finance/bank`, `/bank/match`, `/sales-tax`, `/tips` (`components/money-bar.tsx`).
- **Fixed assets** (`docs/phase-9-plan.md` §10; `finance/assets.ts`, `routes/fixed-assets.ts`, `@tably/domain` `fixed-assets.ts`; HQ `/finance/assets`; `assets:view`, `assets:manage`: Owner, Bookkeeper, whole business): the register = 1500 less 1590 on
  any day (`assetsAgainstBooks`, `fixed_assets_vs_ledger` in the hourly check); what else is on 1500 is a figure of its own. **The four accounts are found by `accounts.purpose`, never by code** (a business may use 1590 or 6700 for something else). Straight
  line, whole months: `postDueMonths` (hourly job `fixed-asset-months`, and right after adding or undoing) posts each on its last day, one entry per venue, unique per asset and month. **Adding asks how it is in the books already** (`how`): `booked` takes a line of 1500 and posts
  nothing, `expense` moves one, `bank` and `owned` post and ask first when the books have that amount (409 `MAYBE_BOOKED`). Never edited but for name, kind and note; undone or sold once. **What can take back a line of a bill, an expense or an entry calls
  `assertNoAssetOn` / `assertCreditLeavesAssets`** (409 `ASSET_REGISTERED`). Lock order: `lockAssets`, then the bank, the account, the drawer.
- **Expenses** (`routes/expenses.ts`, `@tably/domain` `expenses.ts`, HQ `/finance/expenses`): the list is every journal line on an expense
  account outside 5xxx (`isExpenseAccount`), so its total is the P&L's. Recording (`expenses`, form-made id = sent twice, posted
  once; `expenseEntry`, source `expense`, not in `POSTS_LATE`) pays from the bank, or the open drawer today (`payFromDrawer`).
  Undo posts the opposite; a drawer already counted keeps its cash and settles against 6100 (`countedDrawerReversal`).
  Receipt photos: `expense_receipts` (insert-only `bytea`, one each, JPEG / PNG / WebP by their bytes, 5 MB; HQ shrinks them
  first), read only through `GET /expenses/:id/receipt`.
- **Payments list** (`routes/payment-list.ts`, `GET /businesses/:id/payments`, `reports:read`, HQ `/reports/payments`): a payment counts on its bill's
  sale entry's day, a refund on its own entry's; totals are compared with the sales summary (`matchesSales`). Money on bills
  still open is listed (`billOpen`), in no total.
- **Month end** (slice 8, `routes/month-end.ts`): `accounting_periods`, one row per month lock (never deleted, unlocked once with a
  reason; `finance:close`). Every posting goes through `openDayFor` (`ledger/periods.ts`): in a locked month POS, Relay and their
  stock entries (`POSTS_LATE`) move to the first open day with `late_of`; anything a person dated is 409 `PERIOD_LOCKED`; a
  trigger backs it up. **A new posting that can arrive late must be added to `POSTS_LATE`.** Exports for QuickBooks Online and
  plain CSV (`accountant-export.ts`). HQ `/finance/close`.
- **Scheduled reports** (slice 8): `report_schedules`, BullMQ `report-schedule` every minute (`reports/schedules.ts`); each person's
  CSV comes from the API's own route with their rights. A new report on the hub needs a case in `partsFor`, its tables in
  `@tably/domain` `report-csv.ts`. `format` (csv default, xlsx, pdf) is the file attached. Mail goes through `Mailer` (`mail.ts`): Resend with `RESEND_API_KEY` + `MAIL_FROM`, else only logged.
- **Export menu** (`components/export-menu.tsx`, on every report and finance page; Dashboard, Timesheets, Payroll and QuickBooks keep
  their own downloads): the page's `/export` route with its own query plus `format=csv|xlsx|pdf`, through `reportDownload`
  (`lib/report-file.server.ts`), so filters, totals and rights are the page's. Rows are `ReportTable`s of typed cells
  (`@tably/domain` `report-table.ts`): **one builder per report feeds all three formats and the e-mails**. A plain string is
  text somebody may have typed: the CSV puts `'` before one that looks like a formula, Excel writes it as an inline string,
  never `<f>`. **A CSV's columns and rows do not change** (people's spreadsheets and schedules read them): a new total is
  `filesTotal`, a new table `only: 'files'`. Names, clock and logo come from `GET /businesses/:id/report-header`. "Email
  schedule…" is left out where `report` is null (Journal, General ledger, Trial balance, Expenses, Month end, inventory Usage and
  Price changes). `emailConfigured` (`Mailer.delivers`) false = HQ says that nothing is sent. `pdfkit`, `fflate` and the font
  must stay dependencies of `apps/api` and `apps/hq` too: their bundles load them from there.
- **Print** (beside Export on the same pages): the same `/export` route with `print=1` answers the PDF inline, in a new tab, every row
  with the business, the days and "Page 1 of N". More than `PRINT_MAX_ROWS` (10,000) rows is refused with a page that says so (422, `refuseToPrint`,
  `lib/report-file.server.ts`), never cut off. A loader that pages through rows refuses before it reads them all.
- **Head office**: `locations.kind` `venue` / `head_office` (one per business, fixed once made) carries overheads only. A route
  that starts tables, orders, drawers, devices or stock at a location calls `assertVenue` (`head-office.ts`, 409
  `HEAD_OFFICE`).
- HQ: `/reports` (hub, favourites, unbuilt reports muted), `/reports/sales/items` and `/reports/sales/staff` (shared
  `SalesReportBar`), `/reports/sales` (range chips from the location's trading day,
  custom dates, location select, compare, CSV at `/reports/sales/export`; helpers in `lib/sales-report.ts` and
  `.server.ts`; SVG charts in token colours).

## Staff and payroll (phase 6)

- Plan and decisions: `docs/phase-6-plan.md` (Tably counts time and estimates gross pay; **the payroll provider, Gusto first,
  calculates taxes and net pay and pays people**; Tably never stores SSNs, bank accounts or tax forms). Designs:
  `docs/design/06 staff/`.
- Slice 1 (`routes/labour.ts`, rules in `@tably/domain` `labour.ts`): `job_roles`, `staff_profiles`, `staff_rates` and
  `minimum_wages` (insert-only versions, `ratesOn` picks the one in force on a day), `labour_settings` per location. Overtime
  rules are a per-location setting (`OVERTIME_RULES`, `weekly40` only so far); HQ warns for a state in
  `STATES_WITH_OWN_OVERTIME` or none set (`overtimeWarning`), and for other state pay rules left to the provider
  (`STATES_WITH_OTHER_PAY_RULES`, `payRuleWarning`: New York's spread of hours). Pay is `payroll:run`, business-wide. HQ `/staff` (`GET /staff/overview`,
  live status/rota/leave/clock checks, role & status filters), `/staff/:membershipId` (`GET /staff/:membershipId`, profile, pay/leave when
  permitted, workweek orders/tips by `membershipId`, attendance, hours and 7-day shifts, recent activity from id-bearing records without
  `"Sent to the kitchen"`/voids/discounts; out-of-scope memberships answer 404, `Manage` hidden when `beyondAccess`; **a new part of these pages needs its rule in
  `test/staff-pages-access.test.ts`**),
  `/staff/job-roles`, `/staff/:membershipId/pay`, `/locations/:id/labour`.
- Slice 2 (`routes/clock.ts`, maths in `@tably/labour`): `time_entries` / `time_breaks` (only ever clocked out / ended, one
  open per person / entry). Terminal `/terminal/clock*` for a PIN sign-in on a terminal; HQ `GET /locations/:id/on-now`.
- Slice 3: on a Relay location the clock runs on the Relay (`clock-routes.ts`, SQLite `live_time_entries`), events
  `time.clocked_in|break_started|break_ended|clocked_out` carry the whole entry and `relay/apply.ts` writes them (`source
'relay'`, at the time they happened). The snapshot carries each person's `jobRoles` and the `breakPolicy`; the takeover
  carries open `timeEntries`. The terminal queues clock changes offline (`local-clock.ts`, outbox key `clock:<membership>`).
- Slice 4 (`routes/timesheets.ts`, `@tably/labour` `pay.ts`: `splitOvertime`, `grossEstimate`, `roundEntry`): `pay_periods`,
  `time_entry_changes` (close / correct, `before` / `after` snapshots, reason, who asked and decided; pending → applied /
  rejected once), `timesheet_approvals`. Time rows change only inside an applied edit (the route sets `app.time_change`, the
  triggers check it) and nothing changes in an approved period (409 `TIMESHEET_LOCKED`). `time:approve` (managers, owners)
  applies edits at once; `staff:manage` alone makes pending ones. **Nobody approves their own hours** (same user): their
  edit waits for another approver, approving it or their timesheet is 403 `OWN_TIME`; owners may, recorded as
  `self_approved` and shown on the timesheet (triggers back it up). Closing an entry replays the person's held Relay clock
  events (`released`). HQ `/timesheets`, `/timesheets/:membershipId` (Close / Correct with a required reason, edit history).
- Slice 5 (`routes/rota.ts`, `@tably/labour` `rota.ts`: `rotaCost`, `labourPpm`): `rota_shifts` (a plan: rows change and go;
  person or open shift, job role, times, unpaid break, `published_at`). `staff:schedule` (managers, owners) plans. Costs are
  at people's own rates only for `payroll:run` (`costBasis: 'pay_rates'`); everyone else gets every shift at its job
  role's standard rate (`standard_rates`), so no total or change in one gives a person's rate away. Forecast = same week last year from the rollups, else the last four weeks' average. Staff see
  published shifts in the clock state's `week` ("My week" on the terminal; on a Relay from the snapshot's `staff[].rota`).
  Timesheets carry `rotaSeconds`. HQ `/rota` (design `rota-week`). The labour % target is per location
  (`labour_settings.labour_target_ppm`, default 30%, set on `/locations/:id/labour`).
- Slice 6 (`routes/leave.ts`, `@tably/labour` `leave.ts`: `leaveBalance`): `leave_policies` (per business; `pto` / `sick` /
  `unpaid`, kept by `tably` (accrual per hour worked, yearly grant, cap, carry-over), the payroll `provider` (balance as
  reported, `leave_adjustments` kind `reported`) or `none`), `leave_adjustments` (insert-only), `leave_requests` (forward-only
  status, trigger: `OWN_TIME` unless owner, `TIMESHEET_LOCKED`). Policies and balances need `payroll:run`; `time:approve`
  decides. Approving opens the person's rota shifts on those days (409 `ON_LEAVE` to plan one there); the rota week carries
  `leave`. Staff ask on the terminal (`routes/terminal-leave.ts`, own requests only; a Relay passes it on, it needs the internet). `leaveSecondsBetween` gives approved leave hours by kind for the pay run. HQ `/leave`.
- Slice 7 (`routes/payroll.ts`, `@tably/ledger` `payrollEntry`, `@tably/domain` `payroll.ts`): role `payroll_admin` (only
  `payroll:run` holders grant it); accounts 7000 / 7010 / 7020 / 2410 / 2420. `pay_runs` (one per locked pay period, forward
  only), `pay_run_lines` / `pay_run_imports` / `pay_run_results` (insert-only; net = gross + tips - employee taxes -
  deductions). Export: plain CSV only; **Gusto is off until its template is in (409 `NEEDS_TEMPLATE`)**. Post = one entry per
  location on the pay date (source `pay_run`), card tips paid close 2200 as `tip_payouts` method `payroll`. HQ `/payroll`,
  `/payroll/:periodId`; Tips column on timesheets.
  **Reversing** a posted run (`POST /pay-runs/:id/reverse`, reason, `entryDate` default the pay date, never before it): the
  owner or a Payroll admin only (role key, business-wide: 403 `OWNER_OR_PAYROLL_ADMIN`; `payroll:run` alone is not enough).
  Each location's entry gets its opposite (`reverseSource`, linked by `reverses_entry_id`; a locked month is 409
  `PERIOD_LOCKED`), its payroll tip payouts are undone (owed again), the run becomes `reversed` (kept, with who / why) and
  the period goes back to `open` (trigger: only once no live run is left), so a corrected run can be made: one **live** run
  per period (partial unique index). Refused when a 1100 line of the run is on a matched bank statement (409
  `WAGES_ALREADY_PAID`: take the statement back or correct by an off-cycle run and a manual entry).
- Slice 8 (`routes/labour-report.ts`, `@tably/domain` `labour-report.ts`): `GET /businesses/:id/labour-report?from&to&locationId`
  (`reports:read`, `scopeOf`): clocked hours (`timeSheetOf` maths) and cost by job role, day and location, published rota
  hours beside them, net sales from the sale / refund entries. Cost at own rates and salaries (`salaryForDays`) only for
  `payroll:run`, else job roles' standard rates and no salaries (the rota's rule). HQ `/reports/labour` (hub section
  Staff, report key `labour`, CSV and scheduled e-mails through `labourRows`).

## Subscriptions and the storefront (phase 7)

- Plan and decisions: `docs/phase-7-plan.md` (answers in §14; Stripe **test mode only**, behind a `PaymentProcessor`
  interface, nothing outside its adapter depends on Stripe; no secret key in code or git). **Since 2026-12-23 (§0) Stripe
  is skipped**: the adapter and interface stay, switched off; build nothing new for Stripe or online card payments.
  Online orders are **pay at pickup** (staff accept, the till takes payment); slice 5 and the online-payment parts of
  slices 6 and 8 are postponed. **No processor**: `PAYMENT_PROCESSOR=none` (production's default; `fake` elsewhere)
  makes `createProcessor` answer null: billing routes 409 `NO_PAYMENT_PROCESSOR`, no webhook, HQ hides the card buttons
  and shows `BILLING_CONTACT`. Plans are kept by hand: `pnpm --filter @tably/api subscription:manual <org>
activate|extend|cancel --by --reason [--plan] [--until] [--yes]` (`billing/manual.ts`, schema owner, dry run without
  `--yes`), each change in `subscription_changes` (insert-only tenant table, app reads only); processor `manual` +
  `current_period_end` = paid until, `SubscriptionState.paidUntil`: past it, grace then read-only (`accessOf`). Designs: `docs/design/07 storefront/`.
- Slice 1 (`apps/api/src/billing/plans.ts`, rules in `@tably/domain` `plans.ts`): `plans` (**global**, read-only for
  `tably_app`: price per venue per month, `features`, `max_locations`; seeded with the placeholder **$999.99** and
  `price_is_placeholder`; HQ shows "Price not set") and `subscriptions` (one per organisation, RLS, read-only for the app;
  `location_limit` = a limit Tably's operator set for that organisation, else the plan's). Every organisation starts on a
  30-day **Pro trial** (`seedOrganisation`, migration 0086 for existing ones; the dev seed sets the demo organisation's
  limit to 1000 because e2e keeps adding locations). `accessOf`: `full` / `grace` (14 days after a missed payment or the
  trial's end) / `read_only` (after that, or cancelled). Routes of a
  feature are marked (**Plan guard** below); `requireFeature(tx, org, feature)` is for a route that needs it in one case only
  (publishing a storefront); a new venue calls `assertLocationRoom` (409 `LOCATION_LIMIT`; head offices
  do not count). **Never check a plan on POS, KDS or Relay traffic.** `GET /plans`, `GET /me/subscription`; HQ
  `/settings/plan`. **Prices**: `pnpm --filter @tably/api plans:set-price <plan> <dollars> [--processor-price <id>]` (schema
  owner; a price id alone keeps the placeholder); with `NODE_ENV=production` the API refuses to start while any plan has
  its placeholder (`assertPricesSet`).
- **Plan guard** (`billing/plan-guard.ts`): a route that belongs to a plan's feature is marked `config: { feature }`. HQ
  sign-ins get 403 `NOT_IN_PLAN` for changes, and for reads too unless the organisation has records there
  (`hasFeatureData`: after a downgrade they can still be viewed and exported; `SubscriptionView.keptFeatures`). Left open on
  purpose: answering online orders already placed, paying a supplier bill already entered, unpublishing, and finishing or reversing a pay run already made. **A new inventory, purchasing, payroll or storefront
  route must be marked** (`test/plan-guard.test.ts` sweeps every documented route).
- Slice 2 (`apps/api/src/billing/`): `PaymentProcessor` (`processor.ts`) with two adapters picked by `processors.ts` from
  `PAYMENT_PROCESSOR`: `fake.ts` (default; in memory, its own hosted pages at `/api/v1/fake-processor/*` and webhooks
  signed like Stripe's, delivered by `app.inject`; refused in production) and `stripe.ts` (**the only file that knows
  Stripe**: REST over `fetch`, no SDK; `sk_test_` / `rk_test_` / `pk_test_` keys only; a lint rule in
  `apps/api/eslint.config.js` and `test/stripe.test.ts` keep everything else off it). `billing:manage` (owners only):
  `POST /billing/checkout {planKey}` and `POST /billing/portal` answer the processor's page; `GET /billing/invoices`.
  `POST /billing/webhook` (public, raw body, signature + 5 min window): **webhooks are the only thing that changes a
  subscription**, and `applyProcessorEvent` (`events.ts`) re-reads the subscription from the processor, so replays
  (`processor_events`, global, insert-only, once per event id) and late events cannot move it backwards; an old
  subscription ending after a plan change is `superseded`; going past due or cancelled e-mails the owners. **Read-only**
  (`read-only.ts`, a preHandler on every API route): an HQ sign-in's changes are 409 `READ_ONLY` while `accessOf` is
  `read_only`; reads (exports) stay open, routes with `config: { readOnlyOk: true }` (billing) and `/auth/*` too, and
  terminal, KDS and Relay requests (orders, payments, clocking in and out) are never checked. HQ: `BillingBanner` on every
  page (grace warning, read-only notice with Pay the bill / Export data), Change plan dialog, Manage payment card and
  invoices on `/settings/plan`. Stripe keys to create: `apps/api/README.md` > Payment processor.
- Slice 3 (`routes/storefront.ts`, `routes/public.ts`, `@tably/domain` `storefront.ts`): `storefronts` (one per venue; `slug`
  unique across Tably, `SLUG_PATTERN`, `RESERVED_SLUGS`; never deleted, unpublished instead) and `storefront_hours` (weekly
  periods and dated closed days, replaced as a whole; several a day, a period belongs to the day it opens and may close
  past midnight, `closesMinute` up to 2880; `overlappingPeriods`, `parsePeriod`, `periodLabel` in `@tably/domain`), `menu_items.online` (default true). `storefront:manage` (owners,
  managers) **business-wide**: `GET|PUT /locations/:id/storefront`, `PUT .../storefront/hours`, `POST .../storefront/publish`
  (needs the plan's `storefront` and hours, 409 `NO_HOURS`; a taken address is 409 `SLUG_TAKEN`). **Public API**
  (`/api/v1/public/*`, its own plugin: no JWT, rate limit 120/min per client, `nosniff`, `no-store` unless marked): the tenant
  comes only from `public_storefront_by_slug()` (published only), then `withTenant`; unknown, unpublished, not in the plan and
  read-only all answer the **same 404**. Responses are built field by field and checked by strict schemas
  (`publicStorefrontSchema`, `publicMenuSchema`: the POS menu minus items not online, 86'd or archived; no ids of the
  business, tax, station, cost or staff). Menu and storefront are `public, max-age=60`. **A new public field must be added
  to the schema and to the key lists in `test/storefront.test.ts`.** `apps/storefront` calls the API from its server only
  (`API_URL`); its server entry sets a per-page nonce CSP (`lib/security.ts`, production builds only), HSTS, no framing.
  HQ `/locations/:id/storefront` (Storefront link on the locations list; `STOREFRONT_URL` for links), "Shown on the
  storefront" on menu items. Pages live at `<storefront site>/<slug>` for now (a per-business subdomain later, §14.17).
- **An open menu page** reads `/:slug/menu` every 30 s while in view (`useLiveMenu`), through `sharedStorefront` (one API read per storefront per
  10 s: the API's read limit counts the storefront's server as one guest). A failed read changes nothing on the page.
- **QR codes** (HQ `/qr-codes`, `lib/qr.ts`, `QrCode` in `@tably/ui`): the location's opens `/<slug>`, a table's
  `/<slug>?table=<table id>`, which shows the menu without a basket; while **Table orders** is on it is `/<slug>/t/<secret code>`.
- **What guests can order** (phase 8 slice 7, `PUT /locations/:id/storefront/switches`): `storefronts.pickup_orders` and `.table_orders`, both false until
  somebody turns them on (`storefront_changes`, insert-only, who and when). Pickup off = `closedReason: 'off'` (409 `PICKUP_OFF`), the page is a menu. A test or
  script that places online orders turns pickup on first. Turning off never needs the plan.
- **Orders from the table** (`docs/phase-8-plan.md` §10; `online/table-requests.ts`, `routes/public-table.ts`, `table-requests.ts`, `relay-table.ts`, `@tably/domain`
  `table-orders.ts`): a guest sends a **request** (`table_requests`; lines and totals never change, one waiting per table, answered once); nothing is on a bill, in the
  kitchen, in stock or in the books until a waiter accepts (`tables:answer`, the till only). `putOnBill` adds the lines at the prices of the request to the table's
  open bill, or opens one, and sends only those lines. **Lock order: request, table (`for no key update`, never `for update`: a payment of the table's bill checks the
  table), order.** Requests expire on read after 10 minutes, no job. `table_codes`: one in use per table, replaced once, never deleted; code and tokens go in
  a body, never in an address the API logs, and `redactStatusLinks` hides `/t/<code>`. No answer to a guest names the bill, another table or another venue.
  `tableClosedReason` says why a page takes none (`off`, `unavailable` = no human check, `offline`, `paused`, `closed`). At a Relay location the Relay claims
  a request in the cloud and puts it on the bill itself (`apps/relay/src/table-routes.ts`, SQLite `live_table_requests`, `recover()`; `tableRequestId` on the order
  event links the bill): Relay 0.1.9 (`TABLE_ORDERS_RELAY_VERSION`, 409 `RELAY_TOO_OLD`). Report `GET /businesses/:id/table-orders-report` (`reports:table_orders`), HQ
  `/reports/operations/table-orders`. They count as `venue` sales.
- Slice 4 (`@tably/pos-core` `quote.ts`, `@tably/domain` `storefront-quote.ts`): `quoteOnlineOrder` prices a basket from the
  online menu (`priceLine`, tax per line with `computeTax`, totals = sum of lines; fast-check properties), lists lines whose
  item is gone or whose options no longer fit as `problems` (never naming another business's item), and `pickupSlots`:
  15-minute starts inside the hours of today and tomorrow (local, `zonedInstant` across DST), after the lead time, not on a
  closed day, under `slot_capacity` (orders per slot join in slice 6). `POST /public/storefronts/:slug/quotes` (strict
  body: no prices from the browser; at most `MAX_BASKET_LINES` 50 lines and 50 of each, 32 KB; 30/min per guest and
  storefront; `no-store`); a Relay location whose Relay is unseen for 2 min answers 409 `LOCATION_OFFLINE` and its public
  storefront has `orderingOpen: false`. `TRUST_PROXY` (Fastify `trustProxy`) lets public rate limits count guests behind
  the storefront and a load balancer. Storefront: item dialog, basket in `localStorage` per storefront (`lib/basket.ts`,
  `useBasket`), "Your order" priced through the page's action (server to API).
- Slice 6, **pay at pickup** (`routes/public.ts`, `routes/online-orders.ts`, `apps/api/src/online/online-orders.ts`,
  `@tably/domain` `online-orders.ts`): `online_orders` (tenant table; lines and totals never change, status moves forward
  from `pending` once to accepted / rejected / expired, no DELETE: triggers). `POST /public/storefronts/:slug/orders`
  (name, phone, slot, `idempotencyKey`; same key + same request = same order and token, 200; other request 409
  `IDEMPOTENCY_KEY_REUSED`; checkouts per location queue on `lockLocationCheckout`; online orders fill slots
  (`withTaken`); `MAX_OPEN_ORDERS_PER_PHONE` 2, 409 `TOO_MANY_OPEN_ORDERS`; 10 per 10 min per guest). Status page `GET
/public/online-orders/:token`: the token is `statusToken` (HMAC of the id under the first of `STATUS_LINK_KEYS`, never `JWT_SECRET`;
  slice 9), only `tokenHash` is stored, so a link works whatever the keys; `tokenOf` finds a link again from the keys still
  listed (a repeated checkout; 409 `CHECKOUT_TOO_OLD` once its key is gone).
  Staff (`pos:use`, location): `GET /locations/:id/online-orders`, `POST /online-orders/:id/accept` (`makePosOrder`: takeaway
  order with the checkout's lines, sent to the kitchen), `/reject` (reason), `POST /locations/:id/online-pause`
  (`storefronts.paused_until`, 409 `ORDERING_PAUSED`). Expiry after `ONLINE_ORDER_ACCEPT_MINUTES` (10): BullMQ
  `online-order-expiry` + on every read. **The till takes payment**: nothing posts until the POS order is paid. A Relay
  location: see slice 7 below. HQ `/online-orders`; storefront checkout in "Your
  order", status page `/:slug/orders/:token` (no-store, `Referrer-Policy: no-referrer`).
  **Terminal and KDS** (after slice 6): the terminal polls the list every 5 s while signed in (`online-feed.ts`: a chime
  made with Web Audio for each new order and every 30 s while one waits, `OnlineAlert` under the top bar on every screen,
  `OnlineOrdersScreen`: accept, reject with a reason, pause 15 / 30 / 60, to collect, not collected). Two accepts at once
  queue on the row lock and give the same order. **Not collected** (`POST /online-orders/:id/not-collected`, reason;
  `orders:void` or a manager's PIN): an accepted order with no payment is voided (sent lines voided with the reason,
  unsent ones dropped), the online order becomes `not_collected` (closing fields, once: trigger), nothing posts as a sale,
  and the food made is logged as waste by the waste rules (`stock/waste.ts` `wasteOrder`: today's recipes of the sent
  lines, one `stock_waste` row per item, reason `not_collected` (not offered in HQ's Log waste: `LOGGED_WASTE_REASONS`),
  `wasteEntry`; nothing before the first count). KDS tickets carry `online` (guest's first name, `pickupLabel`).

- Slice 7, **online orders at a Relay location** (`apps/relay/src/online-routes.ts`, cloud `routes/relay-online.ts`): the
  cloud decides, the Relay makes the order. Accept writes a `claiming` row (SQLite `live_online_orders`) with the POS order
  id first, claims it in the cloud (`online_orders.relay_order_id`; the same claim again answers the same), then makes the
  order and emits its events; a lost answer is 503 `CLOUD_UNREACHABLE` and a retry or `recover()` (each cloud check, after a
  restart too) finishes it with the same id. The cloud fills `order_id` when the order event syncs (`posOrderIdOf` reads
  either). Expired is 409 `ONLINE_ORDER_EXPIRED`. Not collected on the Relay: `order.cancelled` with `notCollected`, the
  cloud logs the waste (`wasteOrderSafely`). The storefront closes (`closedReason: 'offline'`, 409 `LOCATION_OFFLINE`) once
  the Relay is unseen for 2 min. Drills: `relay-sync.test.ts` > "online orders at a Relay location".

- Slice 8 (what pay at pickup needs): the sales summary's `byChannel` (`SALES_CHANNELS` venue / online, after refunds, adds
  up to the totals; online = an online order points at the order through `order_id` or `relay_order_id`); rollups without it
  are rebuilt on read; HQ "By channel" card on `/reports/sales`, CSV channel table. Processor refunds, payouts, 1030 and
  disputes are postponed with online payments.

- **Guest data retention** (`online/retention.ts`, BullMQ `online-guest-retention` hourly): 90 days after an online order
  (`GUEST_DATA_RETENTION_DAYS`) its guest name becomes "Guest", phone '', note and line notes null, request hash '',
  `anonymised_at` set (trigger: exactly that, once); the POS order's note becomes "Online order" and its line notes null
  (`scrubPosOrders`, also on a late Relay order event). Never amounts, payments, stock or the journal. The Relay clears its
  copy itself (`online.forgetGuests()`, at start and hourly).
  **Deliveries** follow the same days (`anonymiseDeliveries`): `orders.delivery`, the note and the line notes become null, in held events too (`order` and `other`); `withoutOldGuest` keeps a late Relay event from
  bringing them back; the Relay also drops print jobs that old. Tablets forget cached orders after 7 days (`sweepOrders`). **A new copy of an order kept anywhere must be emptied too.**
  Quarantined Relay events of the order lose them too (`scrubQuarantine`, also for one held later: `scrubHeldEvent`).
- **Status links are secrets** (slice 9): never log one. The API's logger uses `logSerializers` and the storefront runs on
  its own server (`apps/storefront/server/main.mjs`, `pnpm start`) whose request log and `handleError` pass everything through
  `redactStatusLinks` (`@tably/domain` `privacy.ts`; `server/redact.mjs` is its plain-JS twin, kept equal by a test). A new
  log of URLs or errors must do the same. Checkout and the order page show `GUEST_PRIVACY_NOTICE`.
- **Human check at checkout** (slice 9, `online/human-check.ts`): `HumanCheck` with `TurnstileCheck` (Cloudflare Turnstile,
  `TURNSTILE_SECRET_KEY`; the storefront shows the widget with `TURNSTILE_SITE_KEY` and its CSP then allows
  `challenges.cloudflare.com`) and `FakeHumanCheck` (`FAKE_HUMAN_TOKEN`, dev and tests; `HUMAN_CHECK` picks). In production
  the fake or a missing secret turns online checkout off (`closedReason: 'unavailable'`, 503 `CHECKOUT_UNAVAILABLE`); a
  repeated checkout skips the check. Limits: 2 open orders and 6 a day per phone and location (429
  `TOO_MANY_ORDERS_FOR_PHONE`), 10 checkouts / 10 min per address. Tests pass `buildApp(config, { human })`.
- **Guest e-mail** (slice 9, `online/guest-mail.ts`): optional `email` at checkout (`GUEST_EMAIL_CONSENT` beside it),
  `online_orders.guest_email` (lower case, never changes, cleared after 90 days). Two mails only, "accepted" and "ready"
  (every kitchen ticket of the POS order done), found from the database: claimed in `online_order_mails` (unique per
  order and kind; `sending` → `sent` / `failed` once; never deleted) in their own transaction, sent outside it, so a
  mail failure never touches an order and nobody gets one twice. The accept and bump routes `kick` a run after commit;
  BullMQ `online-guest-mail` (30 s, `online_guest_mail_targets()`) catches Relay orders. Links use `STOREFRONT_URL` and
  `tokenOf`. `LogMailer` logs a masked address (`maskAddress`), never the text.
- **Caching** (slice 9 audit): every API answer is `no-store` + `nosniff` unless its route sets `Cache-Control` (only the
  public storefront and menu: `public, max-age=60`; menu photos longer, their ids change with them); errors always `no-store`. Storefront pages carry a CSP nonce, so they
  are `private` at most; the status page, quotes and checkout `no-store`. HQ's signed-in answers are `private, no-store`.
  **No guest-specific answer may be cacheable**; a new public route must join the list in `online-orders.test.ts`.

## Currency, tax and the chart of accounts

- `@tably/ledger` has one starter chart, `US_HOSPITALITY_CHART` (2100 "Sales tax payable", 1020 / 6100 / 6200 for drawer cash). `saleEntry()` builds the paid-order
  journal entry (debit tenders; credit sales per revenue account and sales tax payable); it balances to the cent, which
  property tests check.
- HQ **Settings > Taxes & currency** (`/settings`; Taxes, Currency with the second currency, Business): `PATCH /businesses/:id` needs `business:manage`; whoever has
  `currency:rate` alone sees the second currency only, and **the loader asks for nothing else** (`settingsParts`). One form, `business-settings`, whose fields name it (`form=`): the
  second currency's forms stand between them. Saving one part never resets what is typed in another. The currency is read-only. Tax rates are under Menu > Categories & tax.
- Migrations 0008-0012 moved existing data to USD / 8.875% / US chart; `seedDemoMenu` upgrades an untouched demo menu
  to dollar prices in place (it never overwrites prices edited in HQ).

## Relay (phase 2)

- Plan and decisions: `docs/relay-plan.md` (one writer per location, events, conflict rules, slices, and what must be done
  before a real venue pilot: HTTPS on the LAN and device-token auth on every Relay request).
- **Pairing** (slice 2): an unpaired Relay makes an ed25519 key pair (kept in `relay_meta`), asks
  `POST /relay/pairing-requests` for a 6-character code (`RELAY_CODE_ALPHABET`, no 0/O/1/I, 10 min) and shows it on its
  console and in its log. An admin enters it in HQ (`/devices/relay`, `POST /locations/:id/relays`, `devices:manage`);
  the Relay polls `POST /relay/pairing-requests/:id/poll` with its poll secret and collects its credential once (only the
  hash is stored, on a `devices` row of kind `relay` with `public_key`). One active Relay per location (unique index;
  `replace: true` revokes the old one). A revoked/replaced Relay may still `POST /relay/events` (`requireRelayOrRevoked`):
  events up to its `revoked_at` apply, later ones are quarantined `AFTER_REVOCATION`; it sends its queue, empties its
  outbox and shows a new code. HQ shows what a replace leaves behind (`GET /locations/:id/relay`, claim `replaced`).
- **Signed requests**: a paired Relay sends `x-device-token` plus `x-relay-timestamp` and `x-relay-signature` (ed25519 over
  `relaySignedText(method, path, timestamp, sha256(body))`, window 5 min). The API checks them with `requireRelay` in
  `routes/relays.ts` (`auth_relay_by_token_hash`). A Relay credential never works as a tablet token
  (`auth_device_by_token_hash` skips kind `relay`).
- **Tablets on the Relay** (slice 4): the Relay answers the terminal and KDS API (`pos-routes.ts`, `kitchen-routes.ts`)
  like the cloud, on SQLite through pos-core rules (`checkChange`, `ticketsToSend`, ...; the API uses them too). Orders
  are JSON records in `live_orders` (pos-core `OrderState`); every change writes events (pos-core `events.ts`) to the
  outbox in the same transaction (`Store.write`, numbered `seq`). PINs are checked against the snapshot's hashes
  (`hash-wasm`), staff tokens are signed by the Relay. Tablets pair from the console's Terminals page (QR of `/terminal/?pair=<6 digits>`); the apps call
  `GET /api/v1/venue` to learn they are on a Relay (`createRelayLink` in `@tably/ui`) and, when it stops answering, work
  offline (see **Terminal offline queue**) or, signed out, block with "Relay offline".
- **Terminal offline queue** (slice 8, `apps/terminal/src/offline.ts`, `local-order.ts`): a signed-in tablet whose Relay is
  out of reach keeps taking orders: open, add / change / remove new items, covers, notes, send, cancel. Screens call
  `pos.*` (not `api.*`) for these: it sends now, or applies the change locally with pos-core and queues it in the Dexie
  `outbox` (kind `change`, item id = the command id) when the Relay is unreachable or the order already has changes
  waiting. The tablet makes order and line ids (`id` on `POST /orders`, `lineId` on add-line; the Relay keeps them,
  409 `ORDER_EXISTS` / `LINE_EXISTS` on a taken one) and queued requests carry no `version`. `flush` sends oldest first
  with the stored command ids (every 3 s, on reconnect, on sign-in), so nothing applies twice; a refusal is marked failed
  and shown in the top bar until dismissed (a refused `soft` change, e.g. a free item, does not stop the order's later ones). A queued change keeps **the tablet's time**: headers `x-occurred-at` /
  `x-tablet-time`, corrected for the tablet's clock error by `eventTime()` (Relay, `event-time.ts`) into the event time
  (order opened, line created, ticket sent, trading day, `occurredAt`); events carry the Relay's `receivedAt` alongside. Menu and floor are saved on each read for this. Free items and cash
  in / out work offline too (`drawer.*`, key `drawer:<location>`), always with a manager's PIN: it is **never stored readable**
  but sealed (`seal.ts`, RSA-OAEP) with the Relay's key from `GET /venue` for that manager and command id, opened and checked
  when it arrives (`approval-key.ts`). A queued change is taken under the token it was made with, also when that ended since
  (`madeInTime`), with `pos:use` only. **Refused PINs** (`refused-approvals.ts`): a sealed PIN is always checked, also for a
  signed-in manager, and the tablet deletes its sealed copy as soon as the change is answered. A whole bill given free offline
  stays open, on its table and closed to other changes (`WAITING_FOR_PIN`) until then. When it is refused nothing of the change is
  kept; the Relay remembers it (SQLite `refused_approvals`, by command id: a resend gets the same 403, the PIN is not tried or
  counted again) and emits `approval.refused` (`ApprovalAlert`: staff, table, amount). Every terminal shows it (`GET
/locations/:id/approval-alerts`) until someone with `orders:void`, or a manager's PIN, has seen it; HQ has its own, on every
  page (`approval_alerts`, `GET /me/approval-alerts`, `POST /approval-alerts/:id/seen`, `orders:void`, by scope). A new change
  that takes a sealed PIN goes through `authoriseQueued`. **No payments, refunds,
  voids of sent items, drawer count / close, closed bills or printing offline.** A new order change must go through `pos.*` and
  `local-order.ts` to work offline.
- **Revoked devices** (`docs/relay-plan.md` §4): HQ's copy names every revoked tablet and kitchen screen of the organisation (`revokedTokenHashes`, sent to a Relay that asks with `revoked=1`), and
  `findDevice` looks there first: 401 `DEVICE_REVOKED`, also for one the Relay paired itself. `GET /devices` answers `stops` (`now` / `soon` / `offline` / `update`; `devices.relay_told_at` = the Relay named a copy with it in), which HQ
  puts in words (`lib/devices.ts`). Terminal and kitchen screen know it by `unpairedBy` (`@tably/ui`), sign out and show `UnpairedNotice` with the pairing screen. **What a tablet had not sent never goes out under another
  pairing** (`setAside`: listed as not saved). Relay 0.1.11 (`REVOKED_DEVICES_RELAY_VERSION`).
- **Down-sync** (slice 3): once paired, the Relay's cloud check is a signed `GET /relay/snapshot?since=<version>` (HQ shows
  it online): the location's whole HQ copy (menu, revenue accounts, tables, staff with PIN hashes, device token hashes),
  version = SHA-256 of it, `{ changed: false }` when unchanged. Stored in SQLite `hq_snapshot` (`HqData` in
  `apps/relay/src/hq-data.ts`), so the Relay starts offline with its last copy. If HQ revoked it, the Relay forgets
  the credential and the copy and shows a new code. `RELAY_LAN_ADDRESS` overrides the address it reports (it puts virtual network
  cards last by name and MAC).

- **Up-sync** (slice 5): `SyncWorker` sends the outbox oldest first in batches (200 events / 512 KB) to the signed
  `POST /relay/events`; with nothing pending an empty batch is the heartbeat (it reports the queue for HQ). The cloud
  (`apps/api/src/relay/apply.ts`, payloads checked by `relay/event-schemas.ts`) applies a batch in one transaction in
  seq order, skips seqs at or below `relay_streams.last_seq` and answers the new `lastSeq`; the Relay marks only
  confirmed events sent. So a lost answer or a dropped line just resends, and each event takes effect once
  (`apps/api/test/relay-sync.test.ts` runs the real Relay against the API and cuts the line mid-sync). A batch
  starting past `last_seq + 1` is 409 `SEQ_GAP`. Order events carry the whole order, so applying one is an overwrite.
  Money events (`payment.captured`, `refund.issued`, `shift.opened|counted|closed`, `cash.moved`; types in pos-core,
  the Relay writes them from slice 6) post the ledger through `ledger/postings.ts` (shared with the routes) dated
  `dayOf(occurredAt)`: the location's trading day when it happened, never the sync day. The journal source unique index
  backs up the seq check against double posting.
  **Quarantine**: each event is applied in a savepoint (`relay/quarantine.ts`, deferred checks forced before it ends);
  one that fails, or whose order/shift already has an open quarantine (`HELD_BEHIND`), goes to `sync_quarantine` with
  its reason and still counts as done, so the stream moves on. The ack carries `held`; HQ lists them at
  `/devices/sync` (`GET /sync-quarantine`, `POST /sync-quarantine/:id/replay`, `devices:manage`): replay retries the
  aggregate's open events in order until one fails again. Rows are never deleted.
  **One writer**: while a location has an active Relay, the cloud refuses live-data writes for it with 409
  `RELAY_OWNED` (`assertNotRelayOwned`, `relay/owned.ts`: orders, lines, send, cancel, void, payments, refunds, shifts,
  cash, count, close, KDS bump/recall/86). Reads and HQ data (menu, tables, staff) stay in the cloud. Event apply is not
  a route, so it is not affected. A new live-data write route must call it.
  **Order numbers**: every `GET /relay/snapshot` answer carries the cloud's `orderCounters` (latest two trading days,
  outside the version hash) and the Relay raises its SQLite counters to them, so a Relay paired mid-day (or replacing
  another) never reuses a number the cloud gave (`orders_number_unique` would quarantine the order).
  All Relay SQLite access goes through `Store` (one connection): pass `store.alone` to anything that reads or writes.
  **Command ids**: every terminal/KDS change sends `x-command-id`; the Relay records it with the change in
  `Store.write` (`commands.ts`, SQLite `commands`) and answers a repeat with the first result (`x-command-replayed`).
  A write that is not the request's change (wrong PIN counted in `checkPin`) passes `{ command: false }`. The terminal
  retries a change once after a network error, on a Relay only.
  **Device token on every request** (`requireDevice`): every Relay `/api/v1` call needs `x-device-token` except
  `GET /venue` and `POST /devices/pair`; staff tokens are bound to their tablet; command answers to their device.
  **Console PIN**: once paired, console routes (`auth.console`, loopback only) need a manager's PIN session
  (`devices:manage`, `POST /relay/console/sign-in`, httpOnly `tably_console` cookie, 15 min sliding).
  **HTTPS** (`tls.ts`): with `RELAY_HTTPS=on` (default and required when `NODE_ENV=production`) the Relay keeps a P-256
  key, gets `*.r<device id>.<RELAY_DOMAIN>` from signed `POST /relay/certificate` (cloud: `relay/certificates.ts`, a
  Tably CA from `RELAY_CA_CERT` / `RELAY_CA_KEY`, made with `pnpm --filter @tably/api relay:ca <domain>`; name-constrained to `RELAY_DOMAIN`, the API refuses
  a CA that isn't), serves TLS at
  `<a-b-c-d>.r<id>.<domain>` and the console over plain HTTP on `127.0.0.1:RELAY_CONSOLE_PORT` (4101). Dev stays HTTP.
  **Clock**: the sync worker measures `clockOffsetMs` (cloud minus Relay) on every batch; the console warns past
  `RELAY_CLOCK_WARN_MS` (2 min); past the 5 min signature window the cloud refuses with `RELAY_CLOCK_SKEW` (details carry
  `cloudTime`) and the Relay runs offline. Failure drills: `relay-sync.test.ts` > "failure drills (slice 7)".
  **Removed staff**: deactivating staff sets `memberships.deactivated_at`; a Relay event by someone deactivated before it
  happened still applies and adds an `audit_log` row (`relay.removed_staff`; insert-only tenant table, trigger refuses
  UPDATE/DELETE). The approving manager is checked too (events carry `approvedBy: { membershipId, name, hqAt }`), and a
  PIN reset in HQ (`memberships.pin_changed_at`) after the Relay's copy (`hqAt`, in the staff token) but before the event
  is `relay.old_pin`. HQ shows them on `/devices/sync` (`GET /audit-log`, `devices:manage`).
- **Money on the Relay** (slice 6): the cash drawer runs on the Relay (`drawer-routes.ts`: open, cash in/out, blind
  count, close, X/Z report; the cloud's paths, rules and errors) in `live_shifts` / `live_cash_movements`, emitting
  `shift.opened|counted|closed` and `cash.moved`. The blind-count view and the report maths are pos-core `shiftView` /
  `shiftReport`, used by the API too. Payments (cash needs the open, uncounted drawer; card joins it when open), tips,
  split parts and receipts (pos-core `receiptOf`, shared with the API) are in `pos-routes.ts`; `live_payments` holds
  them (`money.ts`: `moneyOf`, `orderOf`), and every order view carries its payments. A payment that pays the bill
  closes it (`paid`, table free) and emits `payment.captured`; the cloud posts the sale.
  Refunds (`payments:refund` or approval; pos-core `planRefund` with the net/tax already given back) go to
  `live_payments` with their lines and emit `refund.issued`; the cloud posts the reversing entry.
  **Takeover**: the first `GET /relay/snapshot` answer (no `since`) carries `takeover` (`relay/takeover.ts`): the drawer
  open at the location with its movements and the orders/payments its report needs, plus every order still open, paid ones whose food is not finished
  (`paidInKitchen`) and the online orders among them. The Relay stores them as they are
  (`apps/relay/src/takeover.ts`, no events), so a drawer or order left in the cloud or on a replaced Relay is finished on the new one.
- **A PC that is paired again** (`docs/relay-plan.md` §8.9; Relay `holds.ts` + `compare.ts`, cloud `relay/takeover.ts` `comparedOf` / `newsFor`, `@tably/domain` `held-bills.ts`, till `held-bills.tsx`): what is live on a Relay
  is what Tably has. What the PC kept is set aside at the first answer (SQLite `live_holds`) and compared (`POST /relay/compare`, 50 at a time). Until then, and while the two do not agree, a bill is shut: 409 `BILL_NOT_COMPARED` /
  `BILL_CONFLICT` / `BILL_SETTLED`. **A new Relay route that changes, pays or prints a bill reads it with `stateToChange`, or calls `assertNotHeld`**; one that only needs it to be there `assertHere`. Kitchen taps on a live bill go on.
  Nothing unsent is ever lost: both records stay, and a manager ends it in HQ (`/devices/sync`: Retry, or "Keep Tably's version" with a reason, `POST /sync-quarantine/:id/keep`, which books nothing).
  The cloud writes no older bill over a newer one of another Relay (`orders.relay_device_id`, `CHANGED_ELSEWHERE`), and tells the running Relay of late changes by `othersMark` in the batch answer (`GET /relay/news`).
- **Printers from HQ** (`routes/printers.ts`, `/devices/printers`, `devices:manage`): the Relay stays the only owner of the list. HQ's
  add / change / remove / test is a `printer_commands` row, handed over in the answer to `POST /relay/events` and done once by id
  (`PrinterCommands`); batches report `printers` and `printerResults` (every 2 s for a minute after one). A test page expires after
  10 min, changes wait for the Relay. A replacing Relay gets the list in `takeover.printers`.
- **Receipt settings** (HQ `/settings/receipts`, `GET|PUT /locations/:id/receipt-settings`, `PUT|DELETE .../receipt-logo`): logo, footer and
  what to show are the business's, the address the location's. They go down in the snapshot, logo included as a 1-bit raster
  (`escpos.ts` `image()`), so they print offline; `receiptOf` applies them. Screens show a receipt with `ReceiptPaper` (`@tably/ui`).
- **Second currency** (`docs/phase-9-plan.md` §8; `@tably/domain` `second-currency.ts`, `routes/second-currency.ts`, `receipts/second-currency.ts`, HQ `/settings`, component `second-currency.tsx`): one line under the total of a **printed bill**, Somali shillings
  (SOS), off by default. Never money: nothing is paid, reported or posted in it. The rate (`currency_rates`, insert-only, the highest `seq` counts) is typed by hand (`currency:rate`, any scope); on / off and the rounding are `business:manage`. **A bill
  keeps the rate of its first print** (`receipt_rates`, one per order, no FK): `POST /orders/:id/receipt/printing` before the browser prints, `live_receipt_rates` and event `receipt.rate_kept` on a Relay (0.1.11, `SECOND_CURRENCY_RELAY_VERSION`). Reading a
  receipt keeps nothing. A new way to print a bill must keep the rate first.
- **Printing**: kitchen tickets and receipts print from the Relay to network ESC/POS printers (TCP 9100), also
  offline. Printers live on the Relay (SQLite `printers`, console Printing page, routes in `printer-routes.ts`
  under `auth.console`); the send route queues `print_jobs` in its `Store.write` (`queueKitchenTickets`, one per
  station and printer; `NO_STATION` = items without one), `POST /orders/:id/receipt/print` queues the bill (409
  `NO_RECEIPT_PRINTER`: the terminal uses the browser's print). `PrintService` (`printing.ts`) sends them per printer
  in order, retries, gives up after 15 min (`failed`, "Print again") and polls paper (DLE EOT 4). Bytes from
  `escpos.ts`, layouts in `print-layouts.ts` (ASCII only). Tests use a fake TCP printer (`pos.test.ts`).
- **Kitchen tickets printed again** (`reprints.ts`, `POST /orders/:id/tickets/:ticketId/reprint`, `pos:use`, a reason, no PIN; the till's "Print again" shows on a Relay only): the paper says
  **REPRINT** when it had printed and **PRINTED LATE** when it never came out. Job and event (`ticket.reprinted`) are one `Store.write`; nothing on the order, its stock or total changes.
  409 `STILL_WAITING`, `NOTHING_TO_PRINT`, `NO_KITCHEN_PRINTER`. "Print again" on the console does the same for tickets that failed (`source: 'console'`). Cloud: `kitchen_reprints` (insert-only, no FK
  to the order, no notes or guest names), `GET /businesses/:id/kitchen-reprints` (`reports:kitchen_reprints`, by scope), HQ `/reports/operations/reprints`, which names venues whose Relay is older than
  0.1.10 (`REPRINTS_RELAY_VERSION`). Relay **0.1.11** is prepared with table orders, reprints, the second currency, staff credit and phase 10's till (bill before payment, fast entry, floor totals; tables and waiters, protected bills, COPY; cash control, `CASH_CONTROL_RELAY_VERSION`; kitchen and waiter, `KITCHEN_STATES_RELAY_VERSION`), not released.
- **Console pages** Sync, Software, Logs (`GET /relay/sync-log|software|logs`, `POST /relay/software/check`; all behind `auth.console`,
  all from this PC). The log shown is a `LogBook` (`log-book.ts`): an allow-list of fields, then `redact`. **A new log field is not
  shown until it is added to `FIELDS`; never add one that can hold a secret, a PIN or a guest's details.**
- **"Relay offline"** (`relay-link.ts` in `@tably/ui`): one failed request is not enough, `/venue` is asked twice first; a 503
  `CLOUD_UNREACHABLE` is the Relay answering. On a Relay `navigator.onLine` is ignored (false on the venue PC without Wi-Fi).
- **Status** (slice 5): the console Overview reads `GET /relay/overview` (`console-routes.ts`, console only: sync queue,
  tablets and kitchen screens with presence from `auth.ts`, online = seen in the last 2 min). HQ reads `GET
/relays/status` (`relaySyncState`: held > attention, unseen 2 min > offline, queue > pending, else synced) through
  the `/relay-status` resource route; `RelayCard` (sidebar, selected location) and `SyncPill` (top bar) poll it.

## Gotchas

- This machine may already run a local Postgres on 5432 and Redis on 6379, so Compose maps the containers to
  **5433 / 6380**. Connection strings in `.env` / `.env.example` use those ports.
- `pnpm` is v12 with a supply-chain policy: new builds need approval in `pnpm-workspace.yaml` (`allowBuilds`).
- TypeScript is pinned to 6.0 (typescript-eslint doesn't support 7 yet). Drizzle ORM is 0.45 (stable), not 1.0 beta.
- Relay uses Node's built-in `node:sqlite` through Drizzle's `sqlite-proxy` driver (no native modules);
  prints an ExperimentalWarning on Node < 26. tsup must keep the `node:` prefix (`removeNodeProtocol: false`):
  `sqlite` alone does not exist. The Relay's `build` starts `dist/main.js` and waits for `/health`
  (`scripts/check-dist.mjs`), so a bundle that cannot start fails `pnpm build`. The bundle is self-contained (every
  dependency inlined, a `require` banner for CommonJS ones, SQLite migrations copied to `dist/migrations`); the check
  runs a copy outside the repo in production mode and stops it by closing stdin (`RELAY_STOP_ON_STDIN_END=1`).
- **Relay as a Windows service** (`apps/relay/service/`): `pnpm --filter @tably/relay installer` (Windows,
  `scripts/installer.mjs`) builds `release/TablyRelaySetup-<version>.exe` with the .NET Framework `csc.exe` and
  `System32\tar.exe` that ship with Windows: `Setup.cs` with the release zip (relay, apps, the building `node.exe`,
  `TablyRelayService.exe`, `uninstall.exe` = `Setup.cs` without payload) as a resource. The bundled node must be an
  **LTS** release (the build refuses another; `--node` / `RELAY_NODE_EXE` names it, e.g. Node 24 like CI). It registers `TablyRelay`
  (automatic, `NT SERVICE\TablyRelay`, restart on failure), the firewall rule (Private, bundled node only), data in
  `C:\ProgramData\Tably\Relay` (ACL: service, SYSTEM, admins) and the Apps & features entry. **Rights go on the data
  folder only, then `icacls <data>\* /reset /T`**: `(OI)(CI)` grants with `/T` after `/inheritance:r` leave files such
  as `.env` with no rights at all (0.1.0's bug; Node's `loadEnvFile` reports that as ENOENT). Setup writes `.env`
  (`RELAY_API_URL`) before starting the service, keeps an existing one (unlocking one an old setup locked) and checks the
  service account can read it; when the Relay does not answer it shows the end of `relay.log`. Under the wrapper the
  Relay refuses to start without a readable `.env` and says why (`env-file.ts`). `/extract <dir>` unpacks and
  `/prepare-data <dir> /api-url <url> [/account <name>]` runs the data-folder steps, both without admin (the
  Windows-only `installer.test.ts`). `RELAY_SIGNTOOL_ARGS` signs every `.exe`. The wrapper exits 1
  when node dies so Windows' recovery restarts it. C# 5 only (no `$""`, `?.`, `=>` members). A release finds its apps
  next to `relay/` (`config.ts`). From Git Bash, `/option` arguments get rewritten as paths: run the setup from
  PowerShell.
- **Relay automatic updates** (`apps/relay/src/updates.ts`, plan §10): only under the wrapper (`RELAY_UPDATE_DIR`)
  and with the release key's public half shipped as `relay/update-key.pem` (`RELAY_RELEASE_KEY` at package time).
  `pnpm --filter @tably/relay release` signs a bundle (`bundle.ts`) into `release/updates/`; the API serves
  `RELAY_UPDATES_DIR` and never checks signatures (the Relay does). Installs only with no open drawer and an empty
  outbox; the state file `<data>\updates\state` (key=value, read by the C# wrapper) drives trial and rollback (exit
  75 = restart into the update; `TABLY_RELAY_TRIAL_SECONDS`, 120). Tests: `relay-sync.test.ts` > "automatic Relay
  updates" (real API) and the Windows-only `apps/relay/test/service.test.ts` (compiled wrapper, rollback).
  **Rollout**: batches carry `software` (stored on `relay_streams`); `relay_rollouts` (one row per org: `everyone_version`,
  `paused`) plus `locations.relay_pilot` decide what `GET /relay/update` offers (`rolloutOffer`: pilots get the newest,
  others up to `everyone_version`, nothing while paused). HQ `/devices/updates` (`/relay-rollout`); changes need
  org-wide `devices:manage`.
- **IPv6 loopback refused** on some machines (the maintainer's Windows box: connections to `::1` fail with `EACCES`,
  likely a VPN/firewall adapter; it comes and goes). Node resolves `localhost` to `::1` first. So server-to-server dev
  addresses use `127.0.0.1` (Vite `/api` and `/relay` proxy targets, HQ `API_URL`, Relay `RELAY_API_URL`, Playwright's
  proxy env); keep new ones that way. The dev servers still listen on `localhost`, so when `::1` is refused run e2e and
  dev with `NODE_OPTIONS=--dns-result-order=ipv4first` (README > Troubleshooting).
- **React Router: never `navigate()` from a fetcher's answer while the fetcher is still `loading`** (its `data` is there before
  the page's refresh after the action is done): the refresh can complete the navigation with the old page's matches, so the
  address changes and the page does not. Wait for `fetcher.state === 'idle'` (storefront `order-card.tsx`), or redirect.
- **Two buttons in turn at one place in a form need a `key`**: React turns the `type="button"` just clicked into the `type="submit"` that takes its place, and the same click submits the form (storefront `quotation.tsx`).
- `fast-check` v5 has no default export: `import * as fc from 'fast-check'`.
- Drizzle wraps Postgres errors as `Failed query: ...`; the real message is in `error.cause`.
- **Finished background jobs are history only** (`queues.ts`): each queue keeps the last 100 completed and 1,000 failed (`KEEP_COMPLETED`, `KEEP_FAILED`), and
  the older ones are cleared when the API starts. Never ask Redis whether something was done; that is Postgres' (a unique source, a claimed row). A new queue takes
  `forQueue` / `forWorker` and joins the list `queues`.
- A transaction is one connection: **never `Promise.all` queries on `tx`**. Outside production `createDb` guards every
  client (`guardSerialQueries`), so an overlapping query rejects with `ParallelQueryError` and tests fail.

## Operations

- **Private test copy** (`infra/staging`, `docs/staging-steps.md` for the owner, `docs/runbooks/staging.md`): production mode behind
  Cloudflare Access, no open port. `bash infra/staging/test.sh` rehearses all of it in Docker (CI too); run it after touching a server's
  start, its settings, the seed or a migration that changes what a dump restores. The API image also holds `dist/tools/*`
  (`tsup.config.ts`: migrate, seed, plans, relay-ca). The seed with `TABLY_STAGING=true` refuses every login written in git. A new setting
  a server needs goes into `compose.yml` too.
- **Behind a proxy**: HQ (`apps/hq/server/main.mjs`) and the storefront read `TRUST_PROXY` like the API; without it React Router sees
  `http://` and refuses every form (400). A Relay sends `RELAY_ACCESS_CLIENT_ID` / `_SECRET` to a copy behind Access, never follows a
  redirect, and takes a sign-in page for `NOT_TABLY` (offline), never for a revocation.
- Before a real venue: `docs/launch-checklist.md` (done / needs the owner / postponed). Runbooks in `docs/runbooks/`
  (backup and restore, key rotation, online ordering). Keep them true when a change touches what they describe.

## Not built yet (phase 1+)

Phase 10 has begun: `docs/phase-10-progress.md`. Phase 7 (`docs/phase-7-plan.md`): slices 1-4 and 6-8 (pay at pickup) are built, 5 and the online-payment parts of 8 are postponed; see its §13 for what is next. Phase 6 is built; what it left out is in `docs/phase-6-plan.md` (each slice's "Not built"). Phase 5 is built; what it left out is in `docs/phase-5-plan.md` §13.
What is left of the Relay phase is listed in `docs/relay-plan.md` §10 ("Still open").
