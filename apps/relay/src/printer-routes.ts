import { schema } from '@tably/db/sqlite';
import {
  newId,
  relayPrinterInputSchema,
  relayPrinterPatchSchema,
  type PrintQueued,
  type RelayPrinter,
  type RelayPrinters,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CONSOLE_DEVICE, RelayError, type RelayAuth } from './auth';
import type { RelayDb } from './db';
import { removePrinter } from './printer-commands';
import { queueTestPages, stationsOf, type PrintService } from './printing';
import { parse } from './parse';
import { reprintFailed, requeueOthers } from './reprints';
import type { Store } from './store';

const { printers } = schema;
const idParam = z.object({ id: z.uuid() });

/**
 * The console's printers (design relay-console-overview: Printers tile, printer rows, Test print; the Printing
 * page has no design). Printers live on this Relay: they are LAN devices and must print with the internet down. The
 * venue PC, signed in, only; HQ manages the same list through `printer-commands.ts`.
 */
export function registerPrinterRoutes(
  app: FastifyInstance,
  { auth, store, printing }: { auth: RelayAuth; store: Store; printing: PrintService },
) {
  async function one(db: RelayDb, id: string): Promise<RelayPrinter> {
    const view = (await printing.views(db)).find((p) => p.id === id);
    if (!view) throw new RelayError(404, 'NOT_FOUND', 'Printer not found');
    return view;
  }

  async function test(ids: string[]): Promise<PrintQueued> {
    const venue = auth.venue();
    const queued = await store.read((db) => queueTestPages(db, venue, ids));
    printing.kick();
    return queued;
  }

  app.get('/relay/printers', async (req, reply): Promise<RelayPrinters> => {
    await auth.console(req, reply);
    return {
      printers: await store.read((db) => printing.views(db)),
      stations: stationsOf(auth.venue()),
    };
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
      await removePrinter(db, id);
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

  /**
   * Failed jobs back into the queue ("Print again"), with another 15 minutes. A kitchen ticket says that it is late and
   * is recorded (`reprints.ts`); receipts and test pages come out as they were.
   */
  app.post('/relay/printers/:id/retry', async (req, reply) => {
    await auth.console(req, reply);
    const { id } = parse(idParam, req.params);
    const venue = auth.venue();
    const { signedIn } = await auth.consoleSession(req);
    const requeued = await store.write(
      venue.identity,
      async (w) => {
        const [printer] = await w.db.select().from(printers).where(eq(printers.id, id));
        if (!printer) throw new RelayError(404, 'NOT_FOUND', 'Printer not found');
        const now = printing.clock();
        const by = {
          membershipId: signedIn?.membershipId ?? null,
          name: signedIn?.name ?? null,
          deviceId: CONSOLE_DEVICE,
        };
        return (
          (await reprintFailed(w, venue, printer, by, now)) + (await requeueOthers(w.db, id, now))
        );
      },
      { command: false },
    );
    printing.kick();
    return { requeued };
  });
}
