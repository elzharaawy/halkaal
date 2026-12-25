// Runs before the e2e API starts (playwright.config.ts). With Postgres or Redis down the API still starts but its
// /health answers 503, and Playwright only reports "Timed out waiting 60000ms from config.webServer". This fails
// at once instead, naming what is down and how to start it.
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import process from 'node:process';

if (!process.env.DATABASE_URL && existsSync('../../.env')) process.loadEnvFile('../../.env');

const services = [
  ['Postgres', process.env.DATABASE_URL],
  ['Redis', process.env.REDIS_URL ?? 'redis://localhost:6379'],
];

function reachable(url) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = connect({
      host: hostname === 'localhost' ? '127.0.0.1' : hostname,
      port: Number(port),
    });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(3000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const down = [];
for (const [name, url] of services) {
  if (!url) down.push(`${name}: no URL set (copy .env.example to .env)`);
  else if (!(await reachable(url))) {
    const { hostname, port } = new URL(url);
    down.push(`${name} is not answering on ${hostname}:${port}`);
  }
}
if (down.length) {
  console.error(
    `e2e needs the databases:\n  ${down.join('\n  ')}\nStart them with \`pnpm db:up\` (Docker Desktop must be running), then \`pnpm db:migrate && pnpm db:seed\` on a new volume.`,
  );
  process.exit(1);
}
