import { expect, type APIRequestContext } from '@playwright/test';
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const API_PORT = Number(process.env.E2E_API_PORT ?? 4000);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const app = (name: string) => path.resolve(import.meta.dirname, '../..', name);

/** The apps a Relay serves are the built ones. */
export function buildRelayApps(names = ['terminal', 'relay-console']) {
  for (const name of names) execSync('pnpm build', { cwd: app(name), stdio: 'ignore' });
}

/** A real Relay (node, its own SQLite file in a temporary folder) on a port of this computer. */
export class RelayProcess {
  readonly url: string;
  private readonly dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-e2e-'));
  private child: ChildProcess | null = null;
  private readonly output: string[] = [];

  constructor(private readonly port: number) {
    this.url = `http://127.0.0.1:${port}`;
  }

  /** Its SQLite file: to look into while it is stopped. */
  get database() {
    return path.join(this.dir, 'relay.sqlite');
  }

  /** `cut`: it cannot reach the cloud, as with the internet down. */
  async start({ cut = false } = {}) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: app('relay'),
      env: {
        ...process.env,
        NODE_ENV: 'development',
        RELAY_PORT: String(this.port),
        RELAY_HOST: '127.0.0.1',
        RELAY_DB_PATH: this.database,
        // Nothing listens on port 9.
        RELAY_API_URL: `http://127.0.0.1:${cut ? 9 : API_PORT}`,
        RELAY_TERMINAL_DIST: path.join(app('terminal'), 'dist'),
        RELAY_KDS_DIST: path.join(app('kds'), 'dist'),
        RELAY_CONSOLE_DIST: path.join(app('relay-console'), 'dist'),
        RELAY_SYNC_INTERVAL_MS: '1000',
        RELAY_PAIRING_POLL_MS: '500',
        RELAY_LAN_ADDRESS: '127.0.0.1',
        LOG_LEVEL: 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d: Buffer) => this.output.push(String(d)));
    child.stderr?.on('data', (d: Buffer) => this.output.push(String(d)));
    this.child = child;
    await expect
      .poll(async () => (await fetch(`${this.url}/health`).catch(() => null))?.ok ?? false, {
        message: `the Relay did not start:\n${this.output.join('')}`,
        timeout: 60_000,
      })
      .toBe(true);
  }

  async stop() {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill();
    });
  }

  get running() {
    return this.child !== null;
  }

  async status() {
    return (await fetch(`${this.url}/relay/status`)).json();
  }

  /** Everything until now is in the cloud. Its status is as of its last look at the queue, so one that began after this counts. */
  async sent() {
    const since = new Date().toISOString();
    await expect
      .poll(
        async () => {
          const { sync } = await this.status();
          const looked = sync?.lastAttemptAt > since && sync.lastSuccessAt >= sync.lastAttemptAt;
          return looked ? sync.pending : null;
        },
        { timeout: 60_000 },
      )
      .toBe(0);
  }

  /** The code it shows is entered "in HQ" (the API), in place of whatever Relay is there. Answers its device id. */
  async pair(request: APIRequestContext, owner: Record<string, string>, locationId: string) {
    let code = '';
    await expect
      .poll(
        async () => {
          const { pairing } = await this.status();
          code = pairing.status === 'unpaired' ? pairing.code : '';
          return code;
        },
        { timeout: 60_000 },
      )
      .not.toBe('');
    const claim = await request.post(`${API}/locations/${locationId}/relays`, {
      headers: owner,
      data: { code, replace: true },
    });
    expect(claim.ok(), await claim.text()).toBe(true);
    // It has the location's HQ copy when it can sign staff in.
    await expect
      .poll(async () => (await this.status()).hqData?.tables ?? 0, { timeout: 60_000 })
      .toBeGreaterThan(0);
    return (await claim.json()).device.id as string;
  }

  /** Stopped, and its folder gone. */
  async remove() {
    await this.stop();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
