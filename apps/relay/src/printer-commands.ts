import { schema } from '@tably/db/sqlite';
import {
  relayPrinterInputSchema,
  type PrinterCommand,
  type PrinterCommandResult,
  type RelayPrinter,
} from '@tably/domain';
import { and, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { RelayDb } from './db';
import type { Venue } from './auth';
import { queueTestPages, type PrintService } from './printing';
import type { Store } from './store';

const { printers, printerCommands, printJobs } = schema;

/** Done ones are remembered this long, so a repeat of one still does nothing. */
const KEEP_MS = 30 * 86_400_000;

/**
 * Printers managed from HQ (Devices > Printers). The list stays here, on the Relay: printing works with the internet
 * down, and the console edits the same one (the last change wins). HQ's changes and test prints come with the answer to
 * a batch; each is done once, in one transaction with its record, and its result goes up with the next batches until
 * one is answered.
 */
export class PrinterCommands {
  /** Until when to report often: someone in HQ is waiting to see what happened. */
  private busyUntil = 0;

  constructor(
    private readonly store: Store,
    private readonly printing: PrintService,
    private readonly log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
    /** Where the Relay is, for the test page; null while it is not paired. */
    private readonly venue: () => Venue | null,
  ) {}

  /** For a batch: how the printers are, and results the cloud has not confirmed. Called with the connection held. */
  async report(
    db: RelayDb,
  ): Promise<{ printers: RelayPrinter[]; printerResults: PrinterCommandResult[] }> {
    await this.settleTests(db);
    const done = await db
      .select()
      .from(printerCommands)
      .where(
        and(
          isNull(printerCommands.reportedAt),
          inArray(printerCommands.status, ['done', 'failed']),
        ),
      )
      .limit(200);
    return {
      printers: (await this.printing.views(db)).slice(0, 100),
      printerResults: done.map((c) => ({
        id: c.id,
        status: c.status as 'done' | 'failed',
        detail: c.detail,
      })),
    };
  }

  /** A test print ends when its page is out, or given up on. */
  private async settleTests(db: RelayDb): Promise<void> {
    const open = await db
      .select({ id: printerCommands.id, status: printJobs.status, error: printJobs.lastError })
      .from(printerCommands)
      .leftJoin(printJobs, eq(printJobs.id, printerCommands.jobId))
      .where(eq(printerCommands.status, 'printing'));
    for (const c of open) {
      if (c.status === 'pending') continue;
      const printed = c.status === 'printed';
      await db
        .update(printerCommands)
        .set({
          status: printed ? 'done' : 'failed',
          detail: printed ? null : (c.error ?? 'It was not printed').slice(0, 300),
        })
        .where(eq(printerCommands.id, c.id));
    }
  }

  /** The cloud answered a batch: what it carried is confirmed, and what HQ still wants gets done. */
  async answered(
    sent: readonly PrinterCommandResult[],
    wanted: readonly PrinterCommand[],
  ): Promise<void> {
    if (sent.length)
      await this.store.read((db) =>
        db
          .update(printerCommands)
          .set({ reportedAt: new Date() })
          .where(
            inArray(
              printerCommands.id,
              sent.map((s) => s.id),
            ),
          ),
      );
    for (const c of wanted) await this.run(c);
    await this.store.read((db) =>
      db
        .delete(printerCommands)
        .where(
          and(
            isNotNull(printerCommands.reportedAt),
            lt(printerCommands.reportedAt, new Date(Date.now() - KEEP_MS)),
          ),
        ),
    );
  }

  private async run(c: PrinterCommand): Promise<void> {
    const did = await this.store.transaction(async (db) => {
      const [known] = await db
        .select({ id: printerCommands.id })
        .from(printerCommands)
        .where(eq(printerCommands.id, c.id));
      if (known) return false;
      const result = await this.carryOut(db, c);
      await db.insert(printerCommands).values({ id: c.id, ...result });
      return true;
    });
    if (!did) return;
    this.busyUntil = Date.now() + 60_000;
    this.log.info({ command: c.id, kind: c.kind, printer: c.printerId }, 'printer command from HQ');
    if (c.kind === 'remove') this.printing.forget(c.printerId);
    if (c.kind === 'save') void this.printing.check(c.printerId);
    this.printing.kick();
  }

  private async carryOut(
    db: RelayDb,
    c: PrinterCommand,
  ): Promise<{ status: 'printing' | 'done' | 'failed'; detail?: string; jobId?: string }> {
    const gone = { status: 'failed' as const, detail: 'The printer is not on the Relay any more' };
    if (c.kind === 'save') {
      const p = relayPrinterInputSchema.safeParse(c.printer);
      if (!p.success)
        return { status: 'failed', detail: p.error.issues[0]?.message ?? 'Not a valid printer' };
      await db
        .insert(printers)
        .values({ id: c.printerId, ...p.data })
        .onConflictDoUpdate({ target: printers.id, set: p.data });
      return { status: 'done' };
    }
    if (c.kind === 'remove') {
      await removePrinter(db, c.printerId);
      return { status: 'done' };
    }
    const venue = this.venue();
    const jobId = venue && (await queueTestPages(db, venue, [c.printerId])).jobIds[0];
    return jobId ? { status: 'printing', jobId } : gone;
  }

  /** Report again soon: a change was just made, or a test page is on its way. */
  get hurry(): boolean {
    return Date.now() < this.busyUntil;
  }
}

/** Take a printer off the list. What it had not printed has nowhere to go: kept as failed (the KDS has the tickets). */
export async function removePrinter(db: RelayDb, id: string): Promise<void> {
  await db
    .update(printJobs)
    .set({ status: 'failed', lastError: 'Printer removed' })
    .where(and(eq(printJobs.printerId, id), eq(printJobs.status, 'pending')));
  await db.delete(printers).where(eq(printers.id, id));
}
