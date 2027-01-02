// Load test of the public storefront routes (phase 7 slice 9): `pnpm --filter @tably/api load:test [seconds]
// [connections]`. **Local test database only**: it makes its own `tably_load` database (dropped and made again each
// run; refused when it is a dev database in .env or Postgres is not on this machine), Redis database 10, and starts
// the built API (production mode) on port 4390. Then, for each route, `connections` loops send requests back to back
// for `seconds`: the storefront, the menu and a quote. It prints requests per second, latency percentiles, errors,
// the CPU the API process and Postgres used, and database transactions per request: the first bottleneck is the one
// that runs out first.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { PLAN_KEYS } from '@tably/domain';
import pg from 'pg';
import { setPlanPrice } from '../src/billing/set-price';
import { createDb } from '../src/db';

const DB = 'tably_load';
const REDIS_DB = 10;
const PORT = 4390;
const host = '127.0.0.1';
const pgPort = Number(process.env.LOAD_PG_PORT ?? 5433);
const redisPort = Number(process.env.LOAD_REDIS_PORT ?? 6380);
const seconds = Number(process.argv[2] ?? 15);
const connections = Number(process.argv[3] ?? 50);
const root = path.resolve(import.meta.dirname, '../../..');
const apiDir = path.resolve(import.meta.dirname, '..');
const base = `http://${host}:${PORT}/api/v1`;
const SLUG = 'load-test';

function fail(message: string): never {
  console.error(`load:test: ${message}`);
  process.exit(1);
}

// ── Never the dev database ──────────────────────────────────────────────────
const devDatabases = new Set(['tably', 'tably_test', 'tably_e2e']);
const envFile = path.join(root, '.env');
if (existsSync(envFile))
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^(DATABASE_URL|DATABASE_OWNER_URL)=(.+)$/.exec(line.trim());
    if (m) devDatabases.add(new URL(m[2]!).pathname.slice(1));
  }
if (devDatabases.has(DB)) fail(`${DB} is a database in use: refusing to drop it`);
const ownerUrl = (db: string) => `postgres://tably_owner:tably_owner@${host}:${pgPort}/${db}`;

const admin = new pg.Client({ connectionString: ownerUrl('postgres') });
try {
  await admin.connect();
} catch (e) {
  fail(`Postgres is not answering on ${host}:${pgPort} (run pnpm db:up): ${(e as Error).message}`);
}
const init = readFileSync(path.join(root, 'infra/postgres/init.sql'), 'utf8');
await admin.query(init.slice(init.indexOf('DO $$'), init.indexOf('$$;') + 3));
await admin.query(`drop database if exists ${DB} with (force)`);
await admin.query(`create database ${DB} owner tably_owner`);
await admin.end();
console.info(`load:test: new database ${DB} on ${host}:${pgPort}`);

await new Promise<void>((resolve, reject) => {
  const socket = connect({ host, port: redisPort });
  socket.once('error', reject);
  socket.once('connect', () => socket.write(`SELECT ${REDIS_DB}\r\nFLUSHDB\r\n`));
  socket.on('data', () => {
    socket.end();
    resolve();
  });
}).catch((e: Error) => fail(`Redis: ${e.message}`));

const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'production',
  DATABASE_URL: `postgres://tably_app:tably_app@${host}:${pgPort}/${DB}`,
  DATABASE_OWNER_URL: ownerUrl(DB),
  REDIS_URL: `redis://${host}:${redisPort}/${REDIS_DB}`,
  // Made for this run: the API runs in production mode, which refuses any secret written in git.
  JWT_SECRET: randomBytes(32).toString('base64url'),
  STATUS_LINK_KEYS: randomBytes(32).toString('base64url'),
  // Not called by these routes; set so checkout counts as open (quotes answer 503 without a human check).
  TURNSTILE_SECRET_KEY: 'load-only-not-a-real-secret',
  API_PORT: String(PORT),
  // One machine sends everything: the per-guest limits would answer 429 to almost all of it.
  RATE_LIMIT_ENABLED: 'false',
  QUEUES_ENABLED: 'false',
  LOG_LEVEL: 'warn',
  SEED_OWNER_PASSWORD: 'tably-dev-password',
};

function run(
  label: string,
  command: string,
  args: string[],
  cwd: string,
  extra: NodeJS.ProcessEnv = {},
) {
  console.info(`load:test: ${label}`);
  const r = spawnSync(command, args, {
    cwd,
    env: { ...env, ...extra },
    stdio: 'inherit',
    shell: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
run('migrate', 'pnpm', ['--filter', '@tably/db', 'db:migrate'], root);
// The seed refuses production; it is demo data in a throwaway database.
run('seed', 'pnpm', ['--filter', '@tably/api', 'db:seed'], root, { NODE_ENV: 'development' });
{
  // Production refuses to start on placeholder prices.
  const { db, pool } = createDb(ownerUrl(DB));
  for (const key of PLAN_KEYS) await setPlanPrice(db, { key, priceMinor: 100_00, by: 'load-test' });
  await pool.end();
}
run('build the API', 'pnpm', ['--filter', '@tably/api', 'build'], root);

// ── The API ─────────────────────────────────────────────────────────────────
console.info(`load:test: start the API on ${PORT}`);
const api: ChildProcess = spawn(process.execPath, ['dist/main.js'], {
  cwd: apiDir,
  env,
  stdio: ['ignore', 'inherit', 'inherit'],
});
const stopApi = () => {
  if (api.exitCode === null) api.kill();
};
process.on('exit', stopApi);
for (let i = 0; ; i++) {
  if (api.exitCode !== null) fail('the API stopped');
  const ok = await fetch(`${base}/health`).then(
    (r) => r.ok,
    () => false,
  );
  if (ok) break;
  if (i > 120) fail('the API did not start');
  await new Promise((r) => setTimeout(r, 500));
}

async function call<T>(method: string, url: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) fail(`${method} ${url}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

// ── A published storefront ─────────────────────────────────────────────────
const login = await call<{ accessToken: string; memberships: { locations?: unknown }[] }>(
  'POST',
  '/auth/login',
  { email: 'owner@harbour.test', password: 'tably-dev-password' },
);
const token = login.accessToken;
const location = '019b2a00-0000-7000-8000-000000000003';
await call(
  'PUT',
  `/locations/${location}/storefront`,
  { slug: SLUG, displayName: 'Load Test' },
  token,
);
await call(
  'PUT',
  `/locations/${location}/storefront/hours`,
  {
    weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      opensMinute: 0,
      closesMinute: 1440,
    })),
    closedDays: [],
  },
  token,
);
await call('POST', `/locations/${location}/storefront/publish`, { published: true }, token);
await call('PUT', `/locations/${location}/storefront/switches`, { pickupOrders: true }, token);
const menu = await call<{
  categories: { items: { id: string; modifierGroups: { minSelect: number }[] }[] }[];
}>('GET', `/public/storefronts/${SLUG}/menu`);
const items = menu.categories.flatMap((c) => c.items);
const plain = items.filter((i) => i.modifierGroups.every((g) => g.minSelect === 0));
const quoteBody = JSON.stringify({
  lines: plain.slice(0, 4).map((i, n) => ({ menuItemId: i.id, quantity: n + 1 })),
});
console.info(
  `load:test: menu of ${items.length} items in ${menu.categories.length} categories; quote of 4 lines`,
);

// ── Measuring ─────────────────────────────────────────────────────────────────
/** CPU seconds the process has used so far. */
function cpuSecondsOf(pid: number): number {
  if (process.platform === 'win32') {
    const r = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds`],
      { encoding: 'utf8' },
    );
    return Number(r.stdout.trim().replace(',', '.'));
  }
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ');
  return (Number(stat[11]) + Number(stat[12])) / 100;
}
/** CPU seconds of the Compose Postgres container (all its processes), or null outside Docker. */
function postgresCpuSeconds(): number | null {
  const r = spawnSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'sh', '-c', 'cat /sys/fs/cgroup/cpu.stat'],
    { cwd: root, encoding: 'utf8' },
  );
  const m = /usage_usec (\d+)/.exec(r.stdout ?? '');
  return m ? Number(m[1]) / 1e6 : null;
}
const stats = new pg.Client({ connectionString: ownerUrl(DB) });
await stats.connect();
const transactions = async () =>
  Number(
    (
      await stats.query<{ n: string }>(
        'select xact_commit + xact_rollback as n from pg_stat_database where datname = $1',
        [DB],
      )
    ).rows[0]!.n,
  );

interface Result {
  route: string;
  requests: number;
  errors: number;
  rps: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  apiCpu: number;
  pgCpu: number | null;
  txPerRequest: number;
}

async function load(
  route: string,
  method: 'GET' | 'POST',
  url: string,
  body?: string,
): Promise<Result> {
  // Warm up (JIT, connections, caches) before measuring.
  const warmEnd = Date.now() + 2_000;
  await Promise.all(
    Array.from({ length: connections }, async () => {
      while (Date.now() < warmEnd) await send();
    }),
  );
  const latencies: number[] = [];
  let errors = 0;
  async function send() {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body,
    }).catch(() => null);
    if (!res) return false;
    await res.arrayBuffer();
    return res.ok;
  }
  const cpu0 = cpuSecondsOf(api.pid!);
  const pg0 = postgresCpuSeconds();
  const tx0 = await transactions();
  const start = performance.now();
  const end = start + seconds * 1000;
  await Promise.all(
    Array.from({ length: connections }, async () => {
      while (performance.now() < end) {
        const t = performance.now();
        const ok = await send();
        latencies.push(performance.now() - t);
        if (!ok) errors += 1;
      }
    }),
  );
  const elapsed = (performance.now() - start) / 1000;
  const cpu = cpuSecondsOf(api.pid!) - cpu0;
  const pg1 = postgresCpuSeconds();
  const tx = (await transactions()) - tx0;
  latencies.sort((a, b) => a - b);
  const at = (q: number) =>
    latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))]!;
  return {
    route,
    requests: latencies.length,
    errors,
    rps: latencies.length / elapsed,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: latencies.at(-1)!,
    apiCpu: (cpu / elapsed) * 100,
    pgCpu: pg0 === null || pg1 === null ? null : ((pg1 - pg0) / elapsed) * 100,
    txPerRequest: tx / latencies.length,
  };
}

console.info(
  `load:test: ${connections} connections, ${seconds} s per route, ${cpus().length} CPU threads, Node ${process.version}`,
);
const results: Result[] = [];
results.push(await load('GET storefront', 'GET', `/public/storefronts/${SLUG}`));
results.push(await load('GET menu', 'GET', `/public/storefronts/${SLUG}/menu`));
results.push(await load('POST quote', 'POST', `/public/storefronts/${SLUG}/quotes`, quoteBody));
await stats.end();
stopApi();

const ms = (n: number) => `${n.toFixed(1)} ms`;
console.info('');
console.info(
  '| Route | Requests | Errors | Req/s | p50 | p95 | p99 | Max | API CPU | Postgres CPU | DB tx / request |',
);
console.info('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of results)
  console.info(
    `| ${r.route} | ${r.requests} | ${r.errors} | ${r.rps.toFixed(0)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p99)} | ${ms(r.max)} | ${r.apiCpu.toFixed(0)}% | ${r.pgCpu === null ? 'n/a' : `${r.pgCpu.toFixed(0)}%`} | ${r.txPerRequest.toFixed(2)} |`,
  );
console.info('');
console.info(
  'CPU is % of one core: the API is one Node process (one JavaScript thread), so near 100% means the API is the limit.',
);
process.exit(0);
