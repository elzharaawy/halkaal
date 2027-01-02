// `pnpm test:e2e:fresh`: the browser tests the way CI runs them, on this machine. A database of their own
// (`tably_e2e`, dropped and made again each run), migrated and seeded from nothing like CI's, Redis database 9
// (emptied first), and their own servers on their own ports (API 4300, HQ 4373, terminal 5375, kitchen display
// 5376, Relay 4310, storefront 4374), so the dev database and any running dev servers are never touched. Arguments go to Playwright
// (`pnpm test:e2e:fresh e2e/clock.spec.ts`). `--parts=3` runs all of them in that many parts at the same time, each with a
// database (`tably_e2e_1`...), Redis database and ports (+100) of its own; HQ and the storefront are built once. Needs `pnpm db:up` (the Compose Postgres and Redis).
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const parts = Number(process.argv.find((a) => a.startsWith('--parts='))?.slice(8) ?? 1);
/** Which part this is (0: all of it). Set by the run that started it. */
const part = Number(process.env.E2E_PART ?? 0);
const DB = part ? `tably_e2e_${part}` : 'tably_e2e';
const REDIS_DB = 9 + part;
const port = (base) => String(base + 100 * part);
const host = process.env.E2E_PG_HOST ?? '127.0.0.1';
const pgPort = Number(process.env.E2E_PG_PORT ?? 5433);
const redisPort = Number(process.env.E2E_REDIS_PORT ?? 6380);
const root = path.resolve(import.meta.dirname, '../../..');
const hqDir = path.resolve(import.meta.dirname, '..');

function fail(message) {
  console.error(`test:e2e:fresh: ${message}`);
  process.exit(1);
}

if (parts > 1) await runParts();

// ── Never the dev database ──────────────────────────────────────────────────
if (!['127.0.0.1', 'localhost'].includes(host)) fail(`refusing to use Postgres on ${host}`);
const devDatabases = new Set(['tably']);
const envFile = path.join(root, '.env');
if (existsSync(envFile))
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^(DATABASE_URL|DATABASE_OWNER_URL)=(.+)$/.exec(line.trim());
    if (m) devDatabases.add(new URL(m[2]).pathname.slice(1));
  }
if (devDatabases.has(DB)) fail(`${DB} is a dev database in .env: refusing to drop it`);

const ownerUrl = (db) => `postgres://tably_owner:tably_owner@${host}:${pgPort}/${db}`;
const appUrl = `postgres://tably_app:tably_app@${host}:${pgPort}/${DB}`;

// ── A new, empty database, set up like CI's (infra/postgres/init.sql makes the roles) ──
const admin = new pg.Client({ connectionString: ownerUrl('postgres') });
try {
  await admin.connect();
} catch (e) {
  fail(`Postgres is not answering on ${host}:${pgPort} (run pnpm db:up): ${e.message}`);
}
const init = readFileSync(path.join(root, 'infra/postgres/init.sql'), 'utf8');
await admin.query(init.slice(init.indexOf('DO $$'), init.indexOf('$$;') + 3));
await admin.query(`drop database if exists ${DB} with (force)`);
await admin.query(`create database ${DB} owner tably_owner`);
await admin.end();
console.info(`test:e2e:fresh: new database ${DB} on ${host}:${pgPort}`);

// ── Redis: an empty database of its own ──────────────────────────────────────
await new Promise((resolve, reject) => {
  const socket = connect({ host, port: redisPort });
  socket.setTimeout(5000, () => reject(new Error('Redis timed out')));
  socket.once('error', (e) =>
    reject(new Error(`Redis is not answering on ${redisPort}: ${e.message}`)),
  );
  socket.once('connect', () => socket.write(`SELECT ${REDIS_DB}\r\nFLUSHDB\r\n`));
  let answer = '';
  socket.on('data', (d) => {
    answer += String(d);
    if (answer.split('\r\n').filter(Boolean).length >= 2) {
      socket.end();
      if (answer.includes('-ERR')) reject(new Error(`Redis: ${answer.trim()}`));
      else resolve();
    }
  });
}).catch((e) => fail(e.message));

// ── Everything below runs with these, whatever .env says (the environment wins over .env) ──
const API_PORT = port(4300);
const env = {
  ...process.env,
  E2E_FRESH: '1',
  DATABASE_URL: appUrl,
  DATABASE_OWNER_URL: ownerUrl(DB),
  REDIS_URL: `redis://${host}:${redisPort}/${REDIS_DB}`,
  JWT_SECRET: 'ci-only-jwt-secret-ci-only-jwt-secret-12345',
  STATUS_LINK_KEYS: 'ci-only-status-link-key-ci-only-status-link-1',
  SEED_OWNER_PASSWORD: 'tably-dev-password',
  SEED_DEVICE_TOKEN: 'dev-terminal-token',
  API_URL: `http://127.0.0.1:${API_PORT}`,
  E2E_API_PORT: API_PORT,
  E2E_HQ_PORT: port(4373),
  E2E_TERMINAL_PORT: port(5375),
  E2E_KDS_PORT: port(5376),
  E2E_RELAY_PORT: port(4310),
  E2E_STOREFRONT_PORT: port(4374),
  // Some Windows machines refuse ::1 (README > Troubleshooting).
  NODE_OPTIONS: [process.env.NODE_OPTIONS, '--dns-result-order=ipv4first']
    .filter(Boolean)
    .join(' '),
};

function run(label, command, args, cwd) {
  console.info(`test:e2e:fresh: ${label}`);
  const r = spawnSync(command, args, { cwd, env, stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run('migrate', 'pnpm', ['--filter', '@tably/db', 'db:migrate'], root);
run('seed', 'pnpm', ['--filter', '@tably/api', 'db:seed'], root);
run('browser tests', 'pnpm', ['exec', 'playwright', 'test', ...process.argv.slice(2)], hqDir);

/** Every part at once, each one's lines in `test-results/part-<n>.log`; the summary of each at the end. */
async function runParts() {
  if (!(parts <= 4)) fail('--parts is 2 to 4');
  for (const app of ['@tably/hq', '@tably/storefront']) {
    const r = spawnSync('pnpm', ['--filter', app, 'build'], {
      cwd: root,
      stdio: 'inherit',
      shell: true,
    });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  const out = path.join(hqDir, 'test-results');
  mkdirSync(out, { recursive: true });
  const rest = process.argv.slice(2).filter((a) => !a.startsWith('--parts='));
  const codes = await Promise.all(
    Array.from({ length: parts }, (_, i) => {
      const n = i + 1;
      const file = path.join(out, `part-${n}.log`);
      const args = [`--shard=${n}/${parts}`, `--output=test-results/part-${n}`, ...rest];
      const child = spawn('node', ['e2e/fresh.mjs', ...args], {
        cwd: hqDir,
        env: {
          ...process.env,
          E2E_PART: String(n),
          E2E_BUILT: '1',
          VITE_CACHE_DIR: `node_modules/.vite-part-${n}`,
        },
      });
      const log = createWriteStream(file);
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
      return new Promise((resolve) => child.on('close', (code) => log.end(() => resolve(code))));
    }),
  );
  for (const [i, code] of codes.entries()) {
    const lines = readFileSync(path.join(out, `part-${i + 1}.log`), 'utf8').split('\n');
    console.info(`part ${i + 1}: ${code === 0 ? 'passed' : 'FAILED'}`);
    for (const l of lines)
      if (/^\s+(x\s|\d+ (passed|failed|flaky|skipped))/.test(l)) console.info(l);
  }
  process.exit(codes.every((c) => c === 0) ? 0 : 1);
}
