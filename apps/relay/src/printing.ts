import { schema } from '@tably/db/sqlite';
import {
  NO_STATION,
  newId,
  type KitchenTicket,
  type PrinterState,
  type PrintQueued,
  type RelayPrinter,
} from '@tably/domain';
import { and, asc, count, eq, inArray, lt, max } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { connect } from 'node:net';
import type { RelayDb } from './db';
import { PAPER_STATUS_REQUEST, paperStatus } from './escpos';
import type { Venue } from './auth';
import { kitchenTicket, testPage } from './print-layouts';
import type { Store } from './store';

const { printers, printJobs } = schema;
export type PrinterRow = typeof printers.$inferSelect;
type JobKind = (typeof printJobs.$inferSelect)['kind'];

/** A job not printed this long after it was made is given up on (`failed`); the console can send it again. */
export const PRINT_GIVE_UP_MS = 15 * 60_000;
/** Printed jobs are kept this long (to show the last print), then deleted. */
const KEEP_PRINTED_MS = 7 * 86_400_000;
const RETRY_MS = [2_000, 5_000, 10_000, 30_000];

export interface PrintJobInput {
  printerId: string;
  kind: JobKind;
  ref: string | null;
  title: string;
  data: Buffer;
}

/** Add jobs (inside the caller's transaction, so they commit with the change that needs them). */
export async function queuePrints(db: RelayDb, jobs: PrintJobInput[]): Promise<string[]> {
  const ids: string[] = [];
  for (const j of jobs) {
    const id = newId();
    ids.push(id);
    await db.insert(printJobs).values({
      id,
      printerId: j.printerId,
      kind: j.kind,
      ref: j.ref,
      title: j.title,
      data: j.data.toString('base64'),
      status: 'pending',
      // Due at once.
      nextAttemptAt: new Date(0),
    });
  }
  return ids;
}

/** Kitchen tickets for the printers of their station (none set up: the kitchen display only). */
export async function queueKitchenTickets(
  db: RelayDb,
  tickets: KitchenTicket[],
  opts: {
    stations: { id: string; name: string }[];
    courseNames: string[];
    timezone: string;
  },
): Promise<number> {
  if (tickets.length === 0) return 0;
  const all = await db.select().from(printers);
  const jobs: PrintJobInput[] = [];
  for (const t of tickets) {
    const key = t.stationId ?? NO_STATION;
    const stationName = opts.stations.find((s) => s.id === t.stationId)?.name ?? null;
    for (const p of all.filter((x) => x.stationIds.includes(key)))
      jobs.push({
        printerId: p.id,
        kind: 'kitchen',
        ref: t.id,
        title: `#${t.orderNumber}${stationName ? ` ${stationName}` : ''}`,
        data: kitchenTicket(t, { ...opts, stationName, columns: p.columns }),
      });
  }
  await queuePrints(db, jobs);
  return jobs.length;
}

/** What a printer can be set up to print kitchen tickets for. */
export const stationsOf = ({ snapshot }: Venue) => [
  ...snapshot.menu.stations.map((s) => ({ id: s.id, name: s.name })),
  { id: NO_STATION, name: 'Items without a station' },
];

/** A test page for each printer given: what it prints, and a column ruler. */
export async function queueTestPages(
  db: RelayDb,
  venue: Venue,
  ids: readonly string[],
): Promise<PrintQueued> {
  const { identity, snapshot } = venue;
  const names = new Map(stationsOf(venue).map((s) => [s.id, s.name]));
  const list = (await db.select().from(printers)).filter((p) => ids.includes(p.id));
  const jobIds = await queuePrints(
    db,
    list.map((p) => ({
      printerId: p.id,
      kind: 'test' as const,
      ref: null,
      title: 'Test print',
      data: testPage({
        printerName: p.name,
        address: `${p.host}:${p.port}`,
        columns: p.columns,
        prints: [
          ...(p.receipts ? ['Receipts'] : []),
          ...p.stationIds.map((s) => names.get(s) ?? 'A removed station'),
        ],
        relayName: identity.name,
        locationName: identity.locationName,
        at: new Date(),
        timezone: snapshot.location.timezone,
        // Printers that print receipts show the logo too: whether it comes out is worth knowing before a guest does.
        logo: p.receipts ? (snapshot.receipt?.logo ?? null) : null,
      }),
    })),
  );
  return { jobIds, printers: list.map((p) => p.name) };
}

/** Send bytes to a raw-TCP (port 9100) printer; resolves once they are written and the printer closed. */
export function sendToPrinter(host: string, port: number, data: Buffer, timeoutMs = 5_000) {
  return new Promise<void>((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error('The printer did not answer')));
    socket.once('error', reject);
    socket.once('connect', () => socket.end(data));
    socket.once('close', (hadError) => {
      if (!hadError) resolve();
    });
  });
}

/** Ask a printer for its paper sensor (DLE EOT 4). A printer that answers nothing is reachable: "Ready". */
export function probePrinter(
  host: string,
  port: number,
  timeoutMs = 3_000,
): Promise<{ state: PrinterState; detail: string }> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let done = false;
    const finish = (r: { state: PrinterState; detail: string }) => {
      if (done) return;
      done = true;
      clearTimeout(quiet);
      socket.destroy();
      resolve(r);
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    socket.setTimeout(timeoutMs, () => finish({ state: 'offline', detail: 'Not answering' }));
    socket.once('error', () => finish({ state: 'offline', detail: 'Not answering' }));
    socket.once('connect', () => {
      socket.write(PAPER_STATUS_REQUEST);
      quiet = setTimeout(() => finish({ state: 'ready', detail: 'Ready' }), 1_500);
    });
    socket.once('data', (d: Buffer) => {
      const paper = paperStatus(d[0] ?? 0);
      finish(
        paper === 'out'
          ? { state: 'paper_out', detail: 'Out of paper' }
          : paper === 'low'
            ? { state: 'paper_low', detail: 'Paper low' }
            : { state: 'ready', detail: 'Ready' },
      );
    });
  });
}

/**
 * The print worker: sends pending jobs to their printers over the LAN, oldest first per printer, and keeps
 * retrying while a printer is off (2 s, 5 s, 10 s, then every 30 s) until the job is 15 minutes old. It checks
 * every printer's paper every 30 s for the console. Nothing here needs the internet.
 */
export class PrintService {
  private readonly status = new Map<string, { state: PrinterState; detail: string; at: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly store: Store,
    private readonly log: FastifyBaseLogger,
    private readonly opts: {
      send?: typeof sendToPrinter;
      probe?: typeof probePrinter;
      tickMs?: number;
      probeMs?: number;
      now?: () => number;
    } = {},
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  start(): void {
    this.timer = setInterval(() => this.kick(), this.opts.tickMs ?? 2_000);
    this.probeTimer = setInterval(() => void this.checkAll(), this.opts.probeMs ?? 30_000);
    void this.prune();
    void this.checkAll();
    this.kick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.timer = this.probeTimer = null;
  }

  /** Print what is due now (after a send or a receipt); a call while running runs once more after it. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.tick()
      .catch((err: unknown) => this.log.error({ err }, 'print worker failed'))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Wait for the current round (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** One round: for each printer, its pending jobs oldest first, until one is not due yet or fails. */
  async tick(): Promise<void> {
    const now = this.now();
    const { due, list } = await this.store.read(async (db) => {
      // Too old to be useful: a kitchen ticket printed 15 minutes late helps no one (the KDS has it).
      await db
        .update(printJobs)
        .set({ status: 'failed' })
        .where(
          and(
            eq(printJobs.status, 'pending'),
            lt(printJobs.createdAt, new Date(now - PRINT_GIVE_UP_MS)),
          ),
        );
      return {
        list: await db.select().from(printers),
        // Every pending job, not only the due ones: a job waiting to retry holds back the jobs after it.
        due: await db
          .select()
          .from(printJobs)
          .where(eq(printJobs.status, 'pending'))
          .orderBy(asc(printJobs.createdAt), asc(printJobs.id)),
      };
    });
    const send = this.opts.send ?? sendToPrinter;
    for (const printer of list) {
      for (const job of due.filter((j) => j.printerId === printer.id)) {
        // Keep the order: until the oldest job prints (or is given up on), the next ones wait for it.
        if (job.nextAttemptAt.getTime() > now) break;
        try {
          await send(printer.host, printer.port, Buffer.from(job.data, 'base64'));
          await this.store.read((db) =>
            db
              .update(printJobs)
              .set({
                status: 'printed',
                printedAt: new Date(this.now()),
                attempts: job.attempts + 1,
              })
              .where(eq(printJobs.id, job.id)),
          );
          if (this.status.get(printer.id)?.state !== 'paper_low')
            this.setStatus(printer.id, 'ready', 'Ready');
        } catch (err) {
          const attempts = job.attempts + 1;
          const wait = RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)]!;
          await this.store.read((db) =>
            db
              .update(printJobs)
              .set({
                attempts,
                lastError: (err as Error).message,
                nextAttemptAt: new Date(this.now() + wait),
              })
              .where(eq(printJobs.id, job.id)),
          );
          this.setStatus(printer.id, 'offline', 'Not answering');
          if (attempts === 1)
            this.log.warn({ printer: printer.name, err }, 'printer not answering: will retry');
          // Keep the order: the next jobs wait for this one.
          break;
        }
      }
    }
    // Jobs for a printer that was removed have nowhere to go.
    const ids = new Set(list.map((p) => p.id));
    const orphans = due.filter((j) => !ids.has(j.printerId)).map((j) => j.id);
    if (orphans.length)
      await this.store.read((db) =>
        db
          .update(printJobs)
          .set({ status: 'failed', lastError: 'Printer removed' })
          .where(inArray(printJobs.id, orphans)),
      );
  }

  private setStatus(id: string, state: PrinterState, detail: string) {
    this.status.set(id, { state, detail, at: new Date(this.now()).toISOString() });
  }

  /** Check every printer's paper and whether it answers (console status). */
  async checkAll(): Promise<void> {
    const list = await this.store.read((db) => db.select().from(printers));
    const probe = this.opts.probe ?? probePrinter;
    for (const p of list) {
      const r = await probe(p.host, p.port);
      this.setStatus(p.id, r.state, r.detail);
    }
  }

  async check(printerId: string): Promise<void> {
    const [p] = await this.store.read((db) =>
      db.select().from(printers).where(eq(printers.id, printerId)),
    );
    if (!p) return;
    const r = await (this.opts.probe ?? probePrinter)(p.host, p.port);
    this.setStatus(p.id, r.state, r.detail);
  }

  /**
   * Failed jobs of a printer go back in the queue (the console's "Print again"). They count as new, so they get
   * another 15 minutes.
   */
  async retry(printerId: string): Promise<number> {
    const rows = await this.store.read((db) =>
      db
        .update(printJobs)
        .set({
          status: 'pending',
          attempts: 0,
          nextAttemptAt: new Date(this.now()),
          createdAt: new Date(this.now()),
        })
        .where(and(eq(printJobs.printerId, printerId), eq(printJobs.status, 'failed')))
        .returning({ id: printJobs.id }),
    );
    this.kick();
    return rows.length;
  }

  forget(printerId: string): void {
    this.status.delete(printerId);
  }

  /** The printers with their status and queue, for the console. */
  async views(db: RelayDb): Promise<RelayPrinter[]> {
    const list = await db.select().from(printers).orderBy(asc(printers.name), asc(printers.id));
    const counts = await db
      .select({ printerId: printJobs.printerId, status: printJobs.status, n: count() })
      .from(printJobs)
      .groupBy(printJobs.printerId, printJobs.status);
    const last = await db
      .select({ printerId: printJobs.printerId, at: max(printJobs.printedAt) })
      .from(printJobs)
      .where(eq(printJobs.status, 'printed'))
      .groupBy(printJobs.printerId);
    const n = (id: string, status: string) =>
      counts.find((c) => c.printerId === id && c.status === status)?.n ?? 0;
    return list.map((p) => {
      const s = this.status.get(p.id);
      const lastAt = last.find((l) => l.printerId === p.id)?.at;
      return {
        id: p.id,
        name: p.name,
        host: p.host,
        port: p.port,
        columns: p.columns,
        receipts: p.receipts,
        stationIds: p.stationIds,
        state: s?.state ?? 'unknown',
        detail: s?.detail ?? 'Checking...',
        checkedAt: s?.at ?? null,
        waiting: n(p.id, 'pending'),
        failed: n(p.id, 'failed'),
        lastPrintedAt: lastAt ? new Date(lastAt).toISOString() : null,
      };
    });
  }

  private async prune(): Promise<void> {
    await this.store.read((db) =>
      db
        .delete(printJobs)
        .where(
          and(
            eq(printJobs.status, 'printed'),
            lt(printJobs.printedAt, new Date(this.now() - KEEP_PRINTED_MS)),
          ),
        ),
    );
  }
}
