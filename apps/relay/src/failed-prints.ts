import { schema } from '@tably/db/sqlite';
import { retryPrintsSchema, tradingDay, type FailedPrint, type RetriedPrints } from '@tably/domain';
import type { EventActor, OrderState } from '@tably/pos-core';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type Venue } from './auth';
import type { RelayDb } from './db';
import { parse } from './parse';
import type { PrintService } from './printing';
import { reprintable, reprintJobs, requeue } from './reprints';
import type { Store } from './store';

/*
 * What did not come out of a printer, on the till (docs/phase-10-plan.md, part 4 §6). The venue PC's console has the same
 * jobs; retried on one, they are gone from the other.
 */

const { liveOrders, printers, printJobs } = schema;
const locationParam = z.object({ locationId: z.uuid() });

/** A printer's own words are for technicians. One without any was never tried: the print before it did not come out. */
const errorText = (lastError: string | null): string =>
  !lastError
    ? 'It waited behind another print'
    : /E(CONN|HOST|NET|TIMED|PIPE)|did not answer|hang up/i.test(lastError)
      ? 'The printer did not answer'
      : lastError;

/** Kitchen tickets and receipts of the current trading day that no printer brought out, oldest first. */
export async function failedPrints(db: RelayDb, venue: Venue, now: Date): Promise<FailedPrint[]> {
  const { location, tables } = venue.snapshot;
  const dayOf = (at: Date) => tradingDay(at, location.timezone, location.dayRolloverHour);
  const jobs = (
    await db
      .select({ job: printJobs, printerName: printers.name })
      .from(printJobs)
      .innerJoin(printers, eq(printers.id, printJobs.printerId))
      .where(and(eq(printJobs.status, 'failed'), ne(printJobs.kind, 'test')))
      .orderBy(asc(printJobs.createdAt), asc(printJobs.id))
  ).filter(({ job }) => dayOf(job.createdAt) === dayOf(now));
  const out: FailedPrint[] = [];
  for (const { job, printerName } of jobs) {
    if (job.kind === 'test' || !job.ref) continue;
    let order: OrderState | undefined;
    if (job.kind === 'kitchen') {
      const found = await reprintable(db, venue, job.ref);
      // Cancelled since: nobody should make it.
      if (!found) continue;
      order = found.state;
    } else {
      const [row] = await db.select().from(liveOrders).where(eq(liveOrders.id, job.ref));
      order = row?.data as OrderState | undefined;
    }
    out.push({
      id: job.id,
      kind: job.kind,
      title: job.title,
      printerName,
      orderNumber: order?.orderNumber ?? null,
      tableName: tables.find((t) => t.id === order?.tableId)?.name ?? null,
      at: job.createdAt.toISOString(),
      error: errorText(job.lastError),
    });
  }
  return out;
}

export function registerFailedPrintRoutes(
  app: FastifyInstance,
  { auth, store, printing }: { auth: RelayAuth; store: Store; printing: PrintService },
) {
  const venueOf = (params: unknown): Venue => {
    const { locationId } = parse(locationParam, params);
    const venue = auth.venue();
    if (locationId !== venue.identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
    return venue;
  };

  app.get('/api/v1/locations/:locationId/failed-prints', async (req) => {
    await auth.pos(req);
    const venue = venueOf(req.params);
    return {
      prints: await store.read((db) => failedPrints(db, venue, printing.clock())),
    };
  });

  /** One write takes them off the list and queues them again, so what two tills retry at once comes out once. */
  app.post(
    '/api/v1/locations/:locationId/failed-prints/retry',
    async (req): Promise<RetriedPrints> => {
      const claims = await auth.pos(req);
      const device = await auth.device(req);
      const venue = venueOf(req.params);
      const { ids } = parse(retryPrintsSchema, req.body);
      const now = printing.clock();
      const by: EventActor = {
        membershipId: claims.mid,
        name: venue.snapshot.staff.find((m) => m.membershipId === claims.mid)?.displayName ?? null,
        deviceId: claims.did,
        hqAt: claims.hq ?? null,
      };
      const result = await store.write(venue.identity, async (w) => {
        const known = new Set((await failedPrints(w.db, venue, now)).map((p) => p.id));
        const jobs = (await w.db.select().from(printJobs).where(inArray(printJobs.id, ids))).filter(
          (j) => known.has(j.id),
        );
        let retried = 0;
        for (const printer of await w.db.select().from(printers))
          retried += await reprintJobs(
            w,
            venue,
            printer,
            jobs.filter((j) => j.printerId === printer.id && j.kind === 'kitchen'),
            { by, source: 'till', tabletName: device.name },
            now,
          );
        retried += await requeue(
          w.db,
          jobs.filter((j) => j.kind === 'receipt').map((j) => j.id),
          now,
        );
        return { retried, prints: await failedPrints(w.db, venue, now) };
      });
      printing.kick();
      return result;
    },
  );
}
