// `pnpm test:e2e:fresh`: the browser tests the way CI runs them, on this machine. A database of their own
// (`tably_e2e`, dropped and made again each run), migrated and seeded from nothing like CI's, Redis database 9
// (emptied first), and their own servers on their own ports (API 4300, HQ 4373, terminal 5375, kitchen display
// 5376, Relay 4310, storefront 4374), so the dev database and any running dev servers are never touched. Arguments go to Playwright
// (`pnpm test:e2e:fresh e2e/clock.spec.ts`). Needs `pnpm db:up` (the Compose Postgres and Redis).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const DB = 'tably_e2e';
const REDIS_DB = 9;
const host = process.env.E2E_PG_HOST ?? '127.0.0.1';
const pgPort = Number(process.env.E2E_PG_PORT ?? 5433);
const redisPort = Number(process.env.E2E_REDIS_PORT ?? 6380);
const root = path.resolve(import.meta.dirname, '../../..');
const hqDir = path.resolve(import.meta.dirname, '..');

function fail(message) {
  console.error(`test:e2e:fresh: ${message}`);
  process.exit(1);
}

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
const API_PORT = '4300';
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
  E2E_HQ_PORT: '4373',
  E2E_TERMINAL_PORT: '5375',
  E2E_KDS_PORT: '5376',
  E2E_RELAY_PORT: '4310',
  E2E_STOREFRONT_PORT: '4374',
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
