import { schema } from '@tably/db/sqlite';
import {
  compareVersions,
  relayUpdateSignedText,
  relayVersionSchema,
  type RelaySoftware,
  type RelayUpdate,
} from '@tably/domain';
import { count, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { unpackBundle } from './bundle';
import type { Store } from './store';

/*
 * Automatic updates (plan §10). The cloud offers the newest release (GET /relay/update); the Relay downloads it,
 * checks its size, SHA-256 and the release signature against the key it shipped with (update-key.pem next to
 * main.js), and unpacks it to <updates>/versions/<version>. It installs only when no drawer is open and the outbox
 * is empty: then, holding the Store, it backs up the database, writes the update state ("trial") and closes the
 * Store, and the process exits with UPDATE_EXIT_CODE. The service wrapper (service/TablyRelayService.cs) starts the
 * new version and gives it TRIAL seconds to report healthy (`confirm`, called by main.ts once it listens). If it
 * exits or stays silent, the wrapper restores the backup, marks the version failed and starts the previous one; a
 * failed version is never offered again to this Relay.
 *
 * The state file (<updates>/state) is key=value lines, read by the C# wrapper too:
 *   version=<the version to run; empty = the one the setup installed>
 *   previous=<what to go back to>
 *   state=ok|trial
 *   failed=<versions that failed their health check, comma-separated>
 *   db=<the SQLite file>   backup=<its copy from just before the update>
 */

/** The Relay exits with this to be started again (into the update) by the service wrapper. */
export const UPDATE_EXIT_CODE = 75;

export interface UpdateState {
  version: string;
  previous: string;
  state: 'ok' | 'trial';
  failed: string[];
  db: string;
  backup: string;
}

export function readUpdateState(dir: string): UpdateState {
  const file = path.join(dir, 'state');
  const kv = new Map<string, string>();
  if (existsSync(file))
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const eq = line.indexOf('=');
      if (eq > 0) kv.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  return {
    version: kv.get('version') ?? '',
    previous: kv.get('previous') ?? '',
    state: kv.get('state') === 'trial' ? 'trial' : 'ok',
    failed: (kv.get('failed') ?? '').split(',').filter(Boolean),
    db: kv.get('db') ?? '',
    backup: kv.get('backup') ?? '',
  };
}

/** Write the state file in one step (the wrapper may read it at any moment). */
export function writeUpdateState(dir: string, s: UpdateState): void {
  mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, 'state.tmp');
  writeFileSync(
    tmp,
    [
      `version=${s.version}`,
      `previous=${s.previous}`,
      `state=${s.state}`,
      `failed=${s.failed.join(',')}`,
      `db=${s.db}`,
      `backup=${s.backup}`,
      '',
    ].join('\r\n'),
  );
  renameSync(tmp, path.join(dir, 'state'));
}

/** The update key that shipped with this build (update-key.pem next to main.js), or null: no updates. */
export function shippedUpdateKey(): KeyObject | null {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'update-key.pem');
  if (!existsSync(file)) return null;
  const key = createPublicKey(readFileSync(file, 'utf8'));
  return key.asymmetricKeyType === 'ed25519' ? key : null;
}

/** The release this process runs from: `<updates>/versions/<v>/relay/main.js` gives v, anything else ''. */
export function runningRelease(dir: string): string {
  const main = path.resolve(fileURLToPath(import.meta.url));
  const versions = path.resolve(dir, 'versions') + path.sep;
  if (!main.toLowerCase().startsWith(versions.toLowerCase())) return '';
  return main.slice(versions.length).split(path.sep)[0] ?? '';
}

export interface UpdateStatus {
  current: string;
  /** Downloaded and checked, waiting to be installed. */
  staged: string | null;
  /** Why the staged version waits: a drawer is open, changes have not reached the cloud. */
  waitingFor: ('drawer' | 'outbox')[];
  lastCheckAt: string | null;
  error: string | null;
}

export interface UpdateOptions {
  /** <data>/updates (the wrapper passes RELAY_UPDATE_DIR). */
  dir: string;
  current: string;
  /** The release key's public half; null turns updates off. */
  publicKey: KeyObject | null;
  store: Store;
  sqlite: DatabaseSync;
  /** The SQLite file (absolute), backed up before an update. */
  dbPath: string;
  log: FastifyBaseLogger;
  /** What runs now: '' = the installed version (default: worked out from this file's path). */
  running?: string;
  checkMs?: number;
  installMs?: number;
}

export class UpdateService {
  /** Set once paired: ask the cloud for a release, and download a bundle. */
  cloud: {
    latest: (current: string) => Promise<RelayUpdate>;
    download: (url: string) => Promise<Buffer>;
  } | null = null;
  /** Called after the Store is closed for the update: main.ts closes the server and exits UPDATE_EXIT_CODE. */
  onRestart: (version: string) => Promise<void> = async () => {};

  readonly status: UpdateStatus;
  private timers: ReturnType<typeof setInterval>[] = [];
  private busy: Promise<unknown> | null = null;

  constructor(private readonly o: UpdateOptions) {
    this.status = {
      current: o.current,
      staged: this.stagedOnDisk(),
      waitingFor: [],
      lastCheckAt: null,
      error: null,
    };
  }

  get enabled(): boolean {
    return this.o.publicKey !== null;
  }

  /** What the Relay reports to HQ with every batch. */
  software(): RelaySoftware {
    let failed: string[] = [];
    try {
      failed = readUpdateState(this.o.dir).failed;
    } catch {
      // no readable state: nothing failed yet
    }
    return {
      version: this.o.current,
      autoUpdates: this.enabled,
      staged: this.status.staged,
      waitingFor: this.status.waitingFor,
      lastCheckAt: this.status.lastCheckAt,
      error: this.status.error ? this.status.error.slice(0, 500) : null,
      failed: failed.slice(-50),
    };
  }

  start(): void {
    if (!this.enabled) {
      this.o.log.info('automatic updates are off: this build has no update key');
      return;
    }
    const check = () => void this.once(() => this.check());
    const install = () => void this.once(() => this.tryInstall());
    // The first check a minute after start (the cloud check and pairing settle first).
    this.timers.push(setTimeout(check, 60_000) as unknown as ReturnType<typeof setInterval>);
    this.timers.push(setInterval(check, this.o.checkMs ?? 6 * 3_600_000));
    this.timers.push(setInterval(install, this.o.installMs ?? 60_000));
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** One job at a time (a check and an install never overlap); errors land in `status.error`. */
  private async once(fn: () => Promise<unknown>): Promise<void> {
    if (this.busy) return;
    this.busy = fn()
      .then(() => {
        this.status.error = null;
      })
      .catch((err: unknown) => {
        this.status.error = (err as Error).message;
        this.o.log.warn({ err }, 'update failed');
      })
      .finally(() => {
        this.busy = null;
      });
    await this.busy;
  }

  /** "Check for updates" on the console: waits for a job under way, then asks the cloud. */
  async checkNow(): Promise<void> {
    await this.busy;
    await this.once(() => this.check());
  }

  /** What an update that fails goes back to. */
  previous(): string | null {
    return readUpdateState(this.o.dir).previous || null;
  }

  private versionsDir() {
    return path.join(this.o.dir, 'versions');
  }

  /** A version already downloaded, checked and newer than this one (survives a restart). */
  private stagedOnDisk(): string | null {
    const dir = this.versionsDir();
    if (!existsSync(dir)) return null;
    const failed = readUpdateState(this.o.dir).failed;
    const ready = readdirSync(dir)
      .filter(
        (v) =>
          relayVersionSchema.safeParse(v).success &&
          !failed.includes(v) &&
          compareVersions(v, this.o.current) > 0 &&
          existsSync(path.join(dir, v, 'relay', 'main.js')),
      )
      .sort(compareVersions);
    return ready.at(-1) ?? null;
  }

  /**
   * Ask the cloud for a newer release; download, check and unpack it. Returns the staged version (null: none).
   * A bundle that fails a check is thrown away and the error kept in `status.error`.
   */
  async check(): Promise<string | null> {
    if (!this.enabled || !this.cloud) return this.status.staged;
    this.status.lastCheckAt = new Date().toISOString();
    const offer = await this.cloud.latest(this.o.current);
    if (!offer.available) return this.status.staged;
    const { version } = offer;
    if (compareVersions(version, this.o.current) <= 0) return this.status.staged;
    if (readUpdateState(this.o.dir).failed.includes(version)) {
      this.o.log.info({ version }, 'update offered, but it failed here before: not installing it');
      return this.status.staged;
    }
    if (this.status.staged === version) return version;

    const bundle = await this.cloud.download(offer.url);
    const sha256 = createHash('sha256').update(bundle).digest('hex');
    if (bundle.length !== offer.size || sha256 !== offer.sha256)
      throw new Error(`Update ${version}: the download does not match its size and SHA-256`);
    const signed = verify(
      null,
      Buffer.from(relayUpdateSignedText(version, sha256)),
      this.o.publicKey!,
      Buffer.from(offer.signature, 'base64'),
    );
    if (!signed) throw new Error(`Update ${version}: the release signature is not valid`);

    const target = path.join(this.versionsDir(), version);
    const partial = `${target}.partial`;
    rmSync(partial, { recursive: true, force: true });
    try {
      unpackBundle(bundle, partial);
      if (!existsSync(path.join(partial, 'relay', 'main.js')))
        throw new Error(`Update ${version}: the bundle has no relay/main.js`);
      rmSync(target, { recursive: true, force: true });
      renameSync(partial, target);
    } finally {
      rmSync(partial, { recursive: true, force: true });
    }
    this.status.staged = version;
    this.o.log.info(
      { version },
      'update downloaded and verified: installs when the drawer is closed and the outbox is empty',
    );
    return version;
  }

  /**
   * Install the staged version if the Relay is quiet: no open drawer, nothing waiting to upload. Holding the Store,
   * it backs up the database and writes the trial state, then closes the Store, so no change can slip in between.
   */
  async tryInstall(): Promise<'installed' | 'nothing' | 'waiting'> {
    const version = this.status.staged;
    if (!version) return 'nothing';
    const installed = await this.o.store.alone(async () => {
      const db = this.o.store.db;
      const [open] = await db
        .select({ n: count() })
        .from(schema.liveShifts)
        .where(eq(schema.liveShifts.status, 'open'));
      const [pending] = await db
        .select({ n: count() })
        .from(schema.outbox)
        .where(eq(schema.outbox.status, 'pending'));
      const waitingFor: UpdateStatus['waitingFor'] = [];
      if ((open?.n ?? 0) > 0) waitingFor.push('drawer');
      if ((pending?.n ?? 0) > 0) waitingFor.push('outbox');
      this.status.waitingFor = waitingFor;
      if (waitingFor.length) return false;

      const backup = path.join(this.o.dir, 'backup.sqlite');
      rmSync(backup, { force: true });
      mkdirSync(this.o.dir, { recursive: true });
      this.o.sqlite.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      const before = readUpdateState(this.o.dir);
      writeUpdateState(this.o.dir, {
        version,
        previous: this.o.running ?? runningRelease(this.o.dir),
        state: 'trial',
        failed: before.failed,
        db: this.o.dbPath,
        backup,
      });
      this.o.store.closeForUpdate(version);
      return true;
    });
    if (!installed) return 'waiting';
    this.o.log.warn({ from: this.o.current, to: version }, 'installing update: restarting');
    await this.onRestart(version);
    return 'installed';
  }

  /**
   * After a start: if this version is on trial, run the health check and, when it passes, tell the wrapper (state
   * ok). Old versions are removed then, except the one to go back to. Returns whether this start was a trial.
   */
  async confirm(healthy: () => Promise<boolean>): Promise<'confirmed' | 'unhealthy' | 'not-trial'> {
    const s = readUpdateState(this.o.dir);
    const running = this.o.running ?? runningRelease(this.o.dir);
    if (s.state !== 'trial' || s.version !== running) return 'not-trial';
    if (!(await healthy())) {
      this.o.log.error({ version: running }, 'update health check failed: the service rolls back');
      return 'unhealthy';
    }
    writeUpdateState(this.o.dir, { ...s, state: 'ok' });
    this.o.log.info(
      { version: running, previous: s.previous || 'installed' },
      'update confirmed healthy',
    );
    const keep = new Set([running, s.previous]);
    const dir = this.versionsDir();
    if (existsSync(dir))
      for (const v of readdirSync(dir))
        if (!keep.has(v) && v !== this.status.staged)
          rmSync(path.join(dir, v), { recursive: true, force: true });
    return 'confirmed';
  }
}
