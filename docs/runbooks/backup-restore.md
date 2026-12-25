# Runbook: backups and restore

Who: Tably's operator. Everything Tably knows lives in one Postgres 18 database (Redis holds only queue state that is
rebuilt). Relays keep their own SQLite copy and outbox and resend anything the cloud has not confirmed.

## What must be in place before the first venue (needs the owner)

- **Managed Postgres 18 with point-in-time recovery** (continuous WAL archiving) and daily snapshots, kept at least 30
  days, copied to another region. Postgres 18 is required (ids default to `uuidv7()`).
- A second, encrypted copy: the nightly logical backup below, on storage the database account cannot delete.
- Someone named to run the monthly restore drill and to be called when a restore is needed.

## Logical backup (nightly, and before every migration in production)

```bash
pg_dump --format=custom --no-password --dbname "$DATABASE_OWNER_URL" --file "tably-$(date -u +%Y%m%dT%H%MZ).dump"
```

- Run it as a role that bypasses row-level security (the provider's admin role, or a superuser). Tenant tables have
  RLS **forced**, so a role subject to it dumps only what it may see.
- The custom format restores table by table and checks every constraint; a dump that does not restore is not a backup.
  Roles (`tably_owner`, `tably_app`) are cluster objects, not in the dump: create them first on a new server
  (`infra/postgres/init.sql`).
- Keep the file encrypted: it holds guests' names, phones and e-mail addresses (for up to 90 days), staff PIN hashes
  and the books.

## Restore

1. **Stop writes.** Scale the API to zero (HQ, cloud terminals and storefronts get errors; Relays keep working offline
   and queue). Do not stop the Relays.
2. **Restore into a new database**, never over the live one:
   ```bash
   createdb --owner tably_owner tably_restored
   pg_restore --no-password --exit-on-error --dbname "postgres://tably_owner@HOST/tably_restored" tably-....dump
   ```
   For point-in-time recovery, use the provider's restore to a new instance at the chosen time instead.
3. **Check the copy** before using it (the drill below does all of this locally): row counts of `orders`, `payments`,
   `journal_entries` and `online_orders` are what you expect; `select count(*) from drizzle.__drizzle_migrations` equals
   the number of migrations in the release; every journal entry balances
   (`select entry_id from journal_lines group by entry_id having sum(debit_minor) <> sum(credit_minor)` returns no row);
   `tably_app` sees no tenant row without `app.org_id` set.
4. **Point the API at it** (`DATABASE_URL`, `DATABASE_OWNER_URL`), run `pnpm db:migrate` (it applies only what is
   missing) and start the API.
5. **Relays catch up by themselves**: each resends every event after the cloud's `relay_streams.last_seq`. Events the
   restored database already has are skipped by sequence number, so nothing posts twice (the journal's source index
   backs that up). Watch `/devices/sync` in HQ for held events.
6. **What a point-in-time restore loses**: cloud-only changes after the restore point (HQ edits, orders and payments at
   cloud locations, online checkouts). Tell the restaurants affected. Guests whose orders are gone get "not found" on
   their status links.

The private test copy has its own nightly backup, which restores and compares itself every time, pictures and logos included:
`docs/runbooks/staging.md`. Its scripts (`infra/staging/backup/`) are a starting point for production.

## The drill (monthly, and after any change to migrations or triggers)

```bash
pnpm test:e2e:fresh                     # fills tably_e2e with realistic data (or name another database below)
pnpm --filter @tably/api restore:drill  # [source] [--keep]
```

`apps/api/scripts/restore-drill.ts` backs up the source with the Compose Postgres's own `pg_dump -Fc` (only reading it),
restores into its **own** database `tably_restore_drill`, and checks the copy:

- every table's row count;
- the migration log;
- forced RLS on the same tables as the source;
- triggers and functions;
- every journal entry balanced;
- `tably_app` sees nothing without an organisation.

It refuses the dev, test, e2e and load databases and anything named in `.env` as its target, and any Postgres not on this
machine. It drops the copy at the end and exits 1 when anything differs.

Runs on 2026-12-23:

- `tably_e2e` (after the e2e suite): 95 tables, 104 migrations, 90 tables with forced RLS, restored in 2.0 s. OK.
- `tably_load` (the full demo seed): OK.
- The first attempt, against the dev database, **failed**. It held 18 order lines whose orders the e2e purge had deleted:
  the purge deleted by `location_id` with foreign keys switched off, and order lines have no `location_id`.
  `pg_restore` refuses such rows, so a production backup in that state would not restore. Fixed: the purge now removes
  rows whose parent is gone (`apps/hq/e2e/purge.ts` `deleteOrphans`). Older dev databases keep their orphans until
  `pnpm db:reset`.
