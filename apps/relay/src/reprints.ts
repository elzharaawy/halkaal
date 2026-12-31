import { schema } from '@tably/db/sqlite';
import {
  DID_NOT_PRINT,
  newId,
  NO_STATION,
  type KitchenTicket,
  type ReprintResult,
} from '@tably/domain';
import { checkChange, type EventActor, type OrderState } from '@tably/pos-core';
import { and, asc, eq, inArray, ne, type SQL } from 'drizzle-orm';
import { RelayError, type Venue } from './auth';
import type { RelayDb } from './db';
import { kitchenTicket } from './print-layouts';
import { KEEP_PRINTED_MS, queuePrints, type PrinterRow } from './printing';
import type { Writer } from './store';
import { kitchenTicketOf, ticketState } from './tickets';

/*
 * Kitchen tickets printed again (docs/phase-9-plan.md §6.2). Nothing about the order, its ticket or its times changes:
 * a print job and its `ticket.reprinted` event, in one transaction. The paper says which of two opposite things it is:
 * REPRINT (it came out before) or PRINTED LATE (it never did).
 */

const { printers, printJobs, liveOrders, liveTickets } = schema;

interface Who {
  by: EventActor;
  reason: string;
  source: 'till' | 'console';
  tabletName: string | null;
  at: Date;
}

const conflict = (code: string, message: string) => new RelayError(409, code, message);

async function loadTicket(db: RelayDb, venue: Venue, ticketId: string) {
  const [row] = await db.select().from(liveTickets).where(eq(liveTickets.id, ticketId));
  if (!row) return null;
  const [order] = await db.select().from(liveOrders).where(eq(liveOrders.id, row.orderId));
  if (!order) return null;
  const state = order.data as OrderState;
  const tableName = (id: string | null) =>
    venue.snapshot.tables.find((t) => t.id === id)?.name ?? null;
  const view = kitchenTicketOf(ticketState(row), state, tableName);
  // What was voided since is not to be made, and nothing of a cancelled order is.
  const lines = state.status === 'void' ? [] : view.lines.filter((l) => l.status !== 'void');
  return { state, sentAt: row.sentAt, ticket: { ...view, lines } };
}

const printedItself = async (db: RelayDb, ticketId: string): Promise<boolean> =>
  (
    await db
      .select({ id: printJobs.id })
      .from(printJobs)
      .where(
        and(
          eq(printJobs.kind, 'kitchen'),
          eq(printJobs.ref, ticketId),
          eq(printJobs.status, 'printed'),
        ),
      )
      .limit(1)
  ).length > 0;

/** Whether a ticket came out of any printer. Printed jobs are kept a week: older tickets count as printed. */
async function hadPrinted(db: RelayDb, ticketId: string, sentAt: Date, at: Date): Promise<boolean> {
  // Cut off another when its items moved: its paper is that one's.
  const [cut] = await db
    .select({ from: liveTickets.splitFromId })
    .from(liveTickets)
    .where(eq(liveTickets.id, ticketId));
  if (cut?.from && !(await printedItself(db, ticketId)))
    return hadPrinted(db, cut.from, sentAt, at);
  const jobs = await db
    .select({ status: printJobs.status })
    .from(printJobs)
    .where(and(eq(printJobs.kind, 'kitchen'), eq(printJobs.ref, ticketId)));
  return (
    jobs.some((j) => j.status === 'printed') ||
    (jobs.length === 0 && at.getTime() - sentAt.getTime() > KEEP_PRINTED_MS)
  );
}

function paper(venue: Venue, t: KitchenTicket, printer: PrinterRow, who: Who, late: boolean) {
  const { menu, location } = venue.snapshot;
  return kitchenTicket(t, {
    stationName: stationName(venue, t),
    courseNames: menu.courseNames,
    timezone: location.timezone,
    columns: printer.columns,
    again: { late, name: who.by.name ?? 'Staff', at: who.at.toISOString(), reason: who.reason },
  });
}

const stationName = (venue: Venue, t: KitchenTicket) =>
  venue.snapshot.menu.stations.find((s) => s.id === t.stationId)?.name ?? null;

const titleOf = (venue: Venue, t: KitchenTicket) =>
  [`#${t.orderNumber}`, stationName(venue, t)].filter(Boolean).join(' ');

function record(w: Writer, venue: Venue, t: KitchenTicket, who: Who, hadNotPrinted: boolean) {
  w.emit({
    type: 'ticket.reprinted',
    occurredAt: who.at.toISOString(),
    by: who.by,
    reprint: {
      id: newId(),
      ticketId: t.id,
      orderId: t.orderId,
      orderNumber: t.orderNumber,
      tableName: t.orderType === 'takeaway' ? null : t.tableName,
      stationName: stationName(venue, t),
      items: t.lines.map((l) => ({ name: l.name, quantity: l.quantity })),
      hadNotPrinted,
      source: who.source,
      reason: who.reason,
      tabletName: who.tabletName,
    },
  });
}

/** The till's "Print again": the whole ticket, on every printer of its station. */
export async function reprintTicket(
  w: Writer,
  venue: Venue,
  ids: { orderId: string; ticketId: string },
  who: Who,
  /** The print worker's clock: a job's age counts from it. */
  now: Date,
): Promise<ReprintResult> {
  const found = await loadTicket(w.db, venue, ids.ticketId);
  if (!found || found.state.id !== ids.orderId)
    throw new RelayError(404, 'NOT_FOUND', 'Kitchen ticket not found');
  checkChange(found.state);
  const { ticket } = found;
  const ofTicket = and(eq(printJobs.kind, 'kitchen'), eq(printJobs.ref, ticket.id));
  const waiting = await w.db
    .select({ id: printJobs.id })
    .from(printJobs)
    .where(and(ofTicket, eq(printJobs.status, 'pending')));
  if (waiting.length)
    throw conflict(
      'STILL_WAITING',
      'This ticket is still waiting for its printer. It comes out by itself when the printer is back.',
    );
  if (ticket.lines.length === 0)
    throw conflict('NOTHING_TO_PRINT', 'Every item of this ticket was voided');
  const key = ticket.stationId ?? NO_STATION;
  const targets = (await w.db.select().from(printers).orderBy(asc(printers.name))).filter((p) =>
    p.stationIds.includes(key),
  );
  if (targets.length === 0)
    throw conflict('NO_KITCHEN_PRINTER', 'No printer is set up for this station');
  const late = !(await hadPrinted(w.db, ticket.id, found.sentAt, now));
  // It takes the place of the ones given up on, so the venue PC cannot bring those out as well.
  await w.db.delete(printJobs).where(and(ofTicket, eq(printJobs.status, 'failed')));
  await queuePrints(
    w.db,
    targets.map((p) => ({
      printerId: p.id,
      kind: 'kitchen' as const,
      ref: ticket.id,
      title: titleOf(venue, ticket),
      data: paper(venue, ticket, p, who, late),
    })),
    now,
  );
  record(w, venue, ticket, who, late);
  return { hadNotPrinted: late, printers: targets.map((p) => p.name) };
}

/** A ticket with something on it still to be made or read; null when it was cancelled since. */
export async function reprintable(db: RelayDb, venue: Venue, ticketId: string) {
  const found = await loadTicket(db, venue, ticketId);
  return found && found.ticket.lines.length > 0 ? found : null;
}

/** The venue PC's "Print again" for kitchen tickets a printer never got: marked, and one line each. */
export async function reprintFailed(
  w: Writer,
  venue: Venue,
  printer: PrinterRow,
  by: EventActor,
  now: Date,
): Promise<number> {
  const failed = await w.db
    .select()
    .from(printJobs)
    .where(
      and(
        eq(printJobs.printerId, printer.id),
        eq(printJobs.kind, 'kitchen'),
        eq(printJobs.status, 'failed'),
      ),
    )
    .orderBy(asc(printJobs.createdAt), asc(printJobs.id));
  return reprintJobs(w, venue, printer, failed, { by, source: 'console', tabletName: null }, now);
}

/** These failed kitchen jobs of one printer again: each takes the place of the one given up on. */
export async function reprintJobs(
  w: Writer,
  venue: Venue,
  printer: PrinterRow,
  failed: readonly (typeof printJobs.$inferSelect)[],
  from: Pick<Who, 'by' | 'source' | 'tabletName'>,
  now: Date,
): Promise<number> {
  const who: Who = { ...from, reason: DID_NOT_PRINT, at: new Date() };
  let n = 0;
  for (const ticketId of new Set(failed.map((j) => j.ref!))) {
    const found = await loadTicket(w.db, venue, ticketId);
    const late = found && !(await hadPrinted(w.db, ticketId, found.sentAt, now));
    await w.db.delete(printJobs).where(
      inArray(
        printJobs.id,
        failed.filter((j) => j.ref === ticketId).map((j) => j.id),
      ),
    );
    // Voided since, or the order cancelled: nobody should make it.
    if (!found || late === null || found.ticket.lines.length === 0) continue;
    await queuePrints(
      w.db,
      [
        {
          printerId: printer.id,
          kind: 'kitchen',
          ref: ticketId,
          title: titleOf(venue, found.ticket),
          data: paper(venue, found.ticket, printer, who, late),
        },
      ],
      now,
    );
    record(w, venue, found.ticket, who, late);
    n += 1;
  }
  return n;
}

/** Receipts and test pages a printer never got go back in the queue as they are. */
export const requeueOthers = (db: RelayDb, printerId: string, now: Date): Promise<number> =>
  again(db, eq(printJobs.printerId, printerId), now);

/** The same for these ones: failed receipts, chosen on the till. */
export const requeue = async (db: RelayDb, ids: readonly string[], now: Date): Promise<number> =>
  ids.length ? again(db, inArray(printJobs.id, [...ids]), now) : 0;

async function again(db: RelayDb, which: SQL, now: Date): Promise<number> {
  const rows = await db
    .update(printJobs)
    .set({ status: 'pending', attempts: 0, nextAttemptAt: now, createdAt: now })
    .where(and(which, eq(printJobs.status, 'failed'), ne(printJobs.kind, 'kitchen')))
    .returning({ id: printJobs.id });
  return rows.length;
}
