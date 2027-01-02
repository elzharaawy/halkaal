// Backup and restore drill (docs/runbooks/backup-restore.md): `pnpm --filter @tably/api restore:drill [source]`.
// Takes a backup of `source` (default: `tably_e2e`, the database `pnpm test:e2e:fresh` fills; any other is only read:
// pg_dump takes no write locks) with the Compose
// Postgres's own pg_dump (custom format, the format the runbook uses), restores it into its **own** database
// `tably_restore_drill` (dropped and made again; refused when it is a database named in .env or one of the dev, test and
// e2e databases, or when Postgres is not on this machine), and checks the copy: every table's row count, the migration
// log, row-level security still forced on every tenant table, triggers and functions, every journal entry balanced, and
// that the runtime role sees no tenant row without its organisation set. It drops the copy at the end (`--keep` keeps
// it) and exits 1 when anything differs.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const TARGET = 'tably_restore_drill';
const host = '127.0.0.1';
const pgPort = Number(process.env.DRILL_PG_PORT ?? 5433);
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const source = args.find((a) => !a.startsWith('--')) ?? 'tably_e2e';
const root = path.resolve(import.meta.dirname, '../../..');

function fail(message: string): never {
  console.error(`restore:drill: ${message}`);
  process.exit(1);
}

// ── Never restore over a database in use ─────────────────────────────────────
const inUse = new Set(['tably', 'tably_test', 'tably_e2e', 'tably_load', 'postgres']);
const envFile = path.join(root, '.env');
if (existsSync(envFile))
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^(DATABASE_URL|DATABASE_OWNER_URL)=(.+)$/.exec(line.trim());
    if (m) inUse.add(new URL(m[2]!).pathname.slice(1));
  }
if (inUse.has(TARGET)) fail(`${TARGET} is a database in use: refusing to restore over it`);
if (source === TARGET) fail('the source and the copy must differ');
if (!/^[a-z_][a-z0-9_]*$/.test(source)) fail(`"${source}" is not a database name`);

const ownerUrl = (db: string) => `postgres://tably_owner:tably_owner@${host}:${pgPort}/${db}`;
const appUrl = (db: string) => `postgres://tably_app:tably_app@${host}:${pgPort}/${db}`;

function compose(argv: string[], input?: Buffer): Buffer {
  const r = spawnSync('docker', ['compose', 'exec', '-T', 'postgres', ...argv], {
    cwd: root,
    input,
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (r.status !== 0) fail(`${argv[0]} failed: ${String(r.stderr).trim()}`);
  return r.stdout;
}

// ── 1. Backup ────────────────────────────────────────────────────────────────
const dir = mkdtempSync(path.join(tmpdir(), 'tably-drill-'));
const file = path.join(dir, `${source}.dump`);
console.info(`restore:drill: backing up ${source} (pg_dump -Fc)`);
const started = Date.now();
const dump = compose(['pg_dump', '-U', 'tably_owner', '-Fc', '--no-password', source]);
await import('node:fs').then((fs) => fs.writeFileSync(file, dump));
console.info(
  `restore:drill: backup ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(1)} s`,
);

// ── 2. Restore into its own database ─────────────────────────────────────────
const admin = new pg.Client({ connectionString: ownerUrl('postgres') });
await admin
  .connect()
  .catch((e: Error) => fail(`Postgres is not answering (pnpm db:up): ${e.message}`));
await admin.query(`drop database if exists ${TARGET} with (force)`);
await admin.query(`create database ${TARGET} owner tably_owner`);
await admin.end();
console.info(`restore:drill: restoring into ${TARGET} (pg_restore --exit-on-error)`);
const restoreStarted = Date.now();
compose(
  ['pg_restore', '-U', 'tably_owner', '--no-password', '--exit-on-error', '-d', TARGET],
  readFileSync(file),
);
console.info(`restore:drill: restored in ${((Date.now() - restoreStarted) / 1000).toFixed(1)} s`);

// ── 3. Check the copy ────────────────────────────────────────────────────────
const src = new pg.Client({ connectionString: ownerUrl(source) });
const dst = new pg.Client({ connectionString: ownerUrl(TARGET) });
await src.connect();
await dst.connect();
const problems: string[] = [];

async function both<T extends pg.QueryResultRow>(sql: string) {
  return [(await src.query<T>(sql)).rows, (await dst.query<T>(sql)).rows] as const;
}

// Row counts, table by table (the owner bypasses nothing: tenant tables are FORCEd, so count with RLS off for the owner
// is not possible; count through a session that may see every organisation instead).
const tables = (
  await src.query<{ name: string }>(
    `select tablename as name from pg_tables where schemaname = 'public' order by tablename`,
  )
).rows.map((r) => r.name);
let rows = 0;
for (const db of [src, dst]) await db.query(`set session_replication_role = replica`);
for (const t of tables) {
  const count = async (db: pg.Client) => {
    await db.query('begin');
    // The owner is subject to FORCE RLS; this drill-only switch lets it count every organisation's rows.
    await db.query(`set local row_security = off`);
    const n = Number(
      (await db.query<{ n: string }>(`select count(*) as n from "${t}"`)).rows[0]!.n,
    );
    await db.query('commit');
    return n;
  };
  const [a, b] = [await count(src), await count(dst)];
  rows += a;
  if (a !== b) problems.push(`${t}: ${a} rows in ${source}, ${b} in the copy`);
}

const [migA, migB] = await both<{ n: string }>(
  `select count(*) as n from drizzle.__drizzle_migrations`,
);
if (migA[0]!.n !== migB[0]!.n) problems.push(`migrations: ${migA[0]!.n} vs ${migB[0]!.n}`);

// Row-level security forced on the same tables as the source (a backup may be of an older version than this code).
const forcedSql = `select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
  and relrowsecurity and relforcerowsecurity order by relname`;
const [forcedA, forcedB] = await both<{ name: string }>(forcedSql);
const forced = forcedB.map((r) => r.name);
for (const { name } of forcedA)
  if (!forced.includes(name)) problems.push(`${name}: row-level security not forced in the copy`);
if (forcedA.length < 50)
  problems.push(`only ${forcedA.length} tables with forced RLS in ${source}`);

const [trigA, trigB] = await both<{ n: string }>(
  `select count(*) as n from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where c.relnamespace = 'public'::regnamespace and not t.tgisinternal`,
);
if (trigA[0]!.n !== trigB[0]!.n) problems.push(`triggers: ${trigA[0]!.n} vs ${trigB[0]!.n}`);
const [fnA, fnB] = await both<{ n: string }>(
  `select count(*) as n from pg_proc where pronamespace = 'public'::regnamespace`,
);
if (fnA[0]!.n !== fnB[0]!.n) problems.push(`functions: ${fnA[0]!.n} vs ${fnB[0]!.n}`);

await dst.query('begin');
await dst.query('set local row_security = off');
const unbalanced = await dst.query<{ n: string }>(
  `select count(*) as n from (select entry_id from journal_lines group by entry_id
     having sum(debit_minor) <> sum(credit_minor)) x`,
);
await dst.query('commit');
if (Number(unbalanced.rows[0]!.n) > 0)
  problems.push(`${unbalanced.rows[0]!.n} unbalanced journal entries`);

// The runtime role on the copy: no organisation set, no tenant rows.
const app = new pg.Client({ connectionString: appUrl(TARGET) });
await app.connect();
for (const t of ['orders', 'online_orders', 'journal_entries', 'memberships']) {
  const n = Number((await app.query<{ n: string }>(`select count(*) as n from "${t}"`)).rows[0]!.n);
  if (n !== 0) problems.push(`tably_app sees ${n} rows of ${t} without an organisation`);
}
await app.end();
await src.end();
await dst.end();

// ── 4. Clean up ───────────────────────────────────────────────────────────────
rmSync(dir, { recursive: true, force: true });
if (!keep) {
  const drop = new pg.Client({ connectionString: ownerUrl('postgres') });
  await drop.connect();
  await drop.query(`drop database if exists ${TARGET} with (force)`);
  await drop.end();
}

console.info(
  `restore:drill: ${tables.length} tables, ${rows} rows, ${migA[0]!.n} migrations, ${forced.length} tables with forced RLS checked`,
);
if (problems.length > 0) {
  console.error(`restore:drill: the copy differs:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.info(`restore:drill: OK${keep ? ` (kept ${TARGET})` : ` (${TARGET} dropped)`}`);
