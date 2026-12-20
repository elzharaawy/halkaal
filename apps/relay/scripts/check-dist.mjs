// Starts the built Relay (dist/main.js) and waits for /health, so a bundle that cannot start fails the
// build. Runs after tsup in `pnpm build`. Dev and tests run the source through tsx, which would not notice
// (an import the bundler rewrote, a dependency left out of package.json, ...).
// It runs a copy of dist/ outside the repo, where no node_modules can be found: the Windows service runs it
// from Program Files the same way. Then it stops it the way the service does (closing stdin) and expects a
// clean exit.
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TIMEOUT_MS = 20_000;

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-dist-'));
const app = path.join(dir, 'app');
cpSync(path.join(root, 'dist'), app, { recursive: true });
const port = await freePort();
const consolePort = await freePort();
const child = spawn(process.execPath, [path.join(app, 'main.js')], {
  cwd: dir,
  env: {
    ...process.env,
    RELAY_PORT: String(port),
    // The production mode: HTTPS on the LAN port (no certificate while unpaired), the console over plain HTTP
    // on loopback, which is where /health is checked.
    NODE_ENV: 'production',
    RELAY_CONSOLE_PORT: String(consolePort),
    RELAY_DB_PATH: path.join(dir, 'relay.sqlite'),
    // Nothing listens on port 9: the Relay starts unpaired and offline, which is enough to boot.
    RELAY_API_URL: 'http://127.0.0.1:9',
    LOG_LEVEL: 'warn',
    RELAY_STOP_ON_STDIN_END: '1',
    // Nothing to serve: only the Relay itself is checked.
    RELAY_TERMINAL_DIST: path.join(dir, 'none'),
    RELAY_KDS_DIST: path.join(dir, 'none'),
    RELAY_CONSOLE_DIST: path.join(dir, 'none'),
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));
const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));

async function healthy() {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return `exited with code ${child.exitCode}`;
    try {
      const res = await fetch(`http://127.0.0.1:${consolePort}/health`);
      const body = await res.json();
      if (res.ok && body.service === 'tably-relay') return null;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return `no answer on /health within ${TIMEOUT_MS / 1000}s`;
}

let problem = await healthy();
if (!problem) {
  // Stop it like the service does; it should close the database and exit 0.
  child.stdin.end();
  const code = await Promise.race([
    exited,
    new Promise((r) => setTimeout(() => r('timeout'), 10_000)),
  ]);
  if (code !== 0) problem = `closing stdin did not stop it cleanly (${code})`;
}
child.kill();
await exited;
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

if (problem) {
  console.error(`dist/main.js did not start: ${problem}\n${output.trim()}`);
  process.exit(1);
}
console.info(
  'dist/main.js starts on its own (outside the repo), answers /health and stops cleanly',
);
