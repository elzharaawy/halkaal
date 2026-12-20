import { schema } from '@tably/db/sqlite';
import {
  newId,
  NO_STATION,
  relayPrinterInputSchema,
  relayPrinterPatchSchema,
  type PrintQueued,
  type RelayPrinter,
  type RelayPrinters,
} from '@tably/domain';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth } from './auth';
import type { RelayDb } from './db';
import { testPage } from './print-layouts';
import { queuePrints, type PrintService } from './printing';
import { parse } from './parse';
import type { Store } from './store';

const { printers, printJobs } = schema;
const idParam = z.object({ id: z.uuid() });

/**
 * The console's printers (design relay-console-overview: Printers tile, printer rows, Test print; the Printing
 * page has no design). Printers live on this Relay only: they are LAN devices, set up where they are, and they
 * work with the internet down. The venue PC, signed in, only.
 */
export function registerPrinterRoutes(
  app: FastifyInstance,
  { auth, store, printing }: { auth: RelayAuth; store: Store; printing: PrintService },
) {
  const stations = () => {
    const { snapshot } = auth.venue();
    return [
      ...snapshot.menu.stations.map((s) => ({ id: s.id, name: s.name })),
      { id: NO_STATION, name: 'Items without a station' },
    ];
  };

  async function one(db: RelayDb, id: string): Promise<RelayPrinter> {
    const view = (await printing.views(db)).find((p) => p.id === id);
    if (!view) throw new RelayError(404, 'NOT_FOUND', 'Printer not found');
    return view;
  }

  /** A test page for each printer given (what it prints, a column ruler), queued now. */
  async function test(ids: string[]): Promise<PrintQueued> {
    const { identity, snapshot } = auth.venue();
    const names = new Map(stations().map((s) => [s.id, s.name]));
    const queued = await store.read(async (db) => {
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
          }),
        })),
      );
      return { jobIds, printers: list.map((p) => p.name) };
    });
    printing.kick();
    return queued;
  }

  app.get('/relay/printers', async (req, reply): Promise<RelayPrinters> => {
    await auth.console(req, reply);
    return { printers: await store.read((db) => printing.views(db)), stations: stations() };
  });

  app.post('/relay/printers', async (req, reply): Promise<RelayPrinter> => {
    await auth.console(req, reply);
    const b = parse(relayPrinterInputSchema, req.body);
    const id = newId();
    const view = await store.read(async (db) => {
      await db.insert(printers).values({ id, ...b });
      return one(db, id);
    });
    void printing.check(id);
    reply.code(201);
    return view;
  });

  app.patch('/relay/printers/:id', async (req, reply): Promise<RelayPrinter> => {
    await auth.console(req, reply);
    const { id } = parse(idParam, req.params);
    const b = parse(relayPrinterPatchSchema, req.body);
    const view = await store.read(async (db) => {
      await one(db, id);
      if (Object.keys(b).length) await db.update(printers).set(b).where(eq(printers.id, id));
      return one(db, id);
    });
    void printing.check(id);
    return view;
  });

  app.delete('/relay/printers/:id', async (req, reply) => {
    await auth.console(req, reply);
    const { id } = parse(idParam, req.params);
    await store.read(async (db) => {
      await one(db, id);
      // What it had not printed has nowhere to go: kept as failed (the kitchen display still has the tickets).
      await db
        .update(printJobs)
        .set({ status: 'failed', lastError: 'Printer removed' })
        .where(and(eq(printJobs.printerId, id), eq(printJobs.status, 'pending')));
      await db.delete(printers).where(eq(printers.id, id));
    });
    printing.forget(id);
    return reply.code(204).send();
  });

  // The Overview's Test print: every printer.
  app.post('/relay/printers/test', async (req, reply): Promise<PrintQueued> => {
    await auth.console(req, reply);
    const all = await store.read((db) => db.select({ id: printers.id }).from(printers));
    if (all.length === 0)
      throw new RelayError(
        409,
        'NO_PRINTERS',
        'No printers are set up: add one on the Printing page',
      );
    return test(all.map((p) => p.id));
  });

  app.post('/relay/printers/:id/test', async (req, reply): Promise<PrintQueued> => {
    await auth.console(req, reply);
    const { id } = parse(idParam, req.params);
    await store.read((db) => one(db, id));
    return test([id]);
  });

  /** Failed jobs back into the queue ("Print again"). */
  app.post('/relay/printers/:id/retry', async (req, reply) => {
    await auth.console(req, reply);
    const { id } = parse(idParam, req.params);
    await store.read((db) => one(db, id));
    return { requeued: await printing.retry(id) };
  });
}
