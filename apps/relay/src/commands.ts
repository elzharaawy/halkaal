import { schema } from '@tably/db/sqlite';
import { eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { AsyncLocalStorage } from 'node:async_hooks';
import { RelayError } from './auth';
import type { RelayDb } from './db';
import type { Store } from './store';

/**
 * Terminal command ids (plan §8.8). Every change a tablet makes carries `x-command-id` (a UUID it made);
 * when the answer is lost it sends the same request with the same id again. The change and the command row
 * commit in one transaction (`Store.write`), so a repeat finds the row and gets the first answer back
 * (`x-command-replayed: true`) instead of applying twice.
 */
export const COMMAND_HEADER = 'x-command-id';
export const REPLAYED_HEADER = 'x-command-replayed';
const KEEP_MS = 7 * 24 * 60 * 60_000;
const ID = /^[A-Za-z0-9-]{8,64}$/;

interface CommandContext {
  commandId: string;
  deviceId: string | null;
  method: string;
  path: string;
  /** Set once the change committed with its command row: the answer is then saved on it. */
  recorded: boolean;
}

const current = new AsyncLocalStorage<CommandContext>();

const mutating = (method: string) => method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';

/** Inside `Store.write`, in its transaction: refuse a command that is already applied, else record it. */
export async function recordCommand(db: RelayDb, write: () => Promise<void>): Promise<() => void> {
  const ctx = current.getStore();
  if (!ctx || ctx.recorded) {
    await write();
    return () => {};
  }
  const [seen] = await db
    .select({ id: schema.commands.commandId })
    .from(schema.commands)
    .where(eq(schema.commands.commandId, ctx.commandId));
  if (seen) throw pending();
  await write();
  await db.insert(schema.commands).values({
    commandId: ctx.commandId,
    deviceId: ctx.deviceId,
    method: ctx.method,
    path: ctx.path,
  });
  return () => (ctx.recorded = true);
}

const pending = () =>
  new RelayError(
    409,
    'COMMAND_PENDING',
    'This change was already made but its answer was not saved. Reload to see it.',
  );

export function registerCommands(app: FastifyInstance, store: Store) {
  app.addHook('onRequest', (req, _reply, done) => {
    const id = req.headers[COMMAND_HEADER];
    if (typeof id !== 'string' || !mutating(req.method) || !req.url.startsWith('/api/v1/')) {
      done();
      return;
    }
    if (!ID.test(id)) {
      done(new RelayError(400, 'BAD_COMMAND_ID', 'x-command-id must be a UUID.'));
      return;
    }
    const path = req.url.split('?')[0] ?? req.url;
    current.run(
      {
        commandId: id,
        deviceId: req.relayDevice?.deviceId ?? null,
        method: req.method,
        path,
        recorded: false,
      },
      done,
    );
  });

  // A repeat: answer what the first one answered.
  app.addHook('preHandler', async (req, reply) => {
    const ctx = current.getStore();
    if (!ctx) return;
    const [row] = await store.read((db) =>
      db.select().from(schema.commands).where(eq(schema.commands.commandId, ctx.commandId)),
    );
    if (!row) return;
    // Another tablet's command: never hand it someone else's answer.
    if (row.deviceId !== ctx.deviceId || row.method !== ctx.method || row.path !== ctx.path)
      throw new RelayError(409, 'COMMAND_REUSED', 'This command id was used for another change.');
    if (row.status === null) throw pending();
    return reply.code(row.status).header(REPLAYED_HEADER, 'true').send(row.response);
  });

  // The first answer is kept for repeats.
  app.addHook('onSend', async (_req, reply, payload) => {
    const ctx = current.getStore();
    if (!ctx?.recorded) return payload;
    ctx.recorded = false;
    const body = typeof payload === 'string' && payload ? (JSON.parse(payload) as unknown) : null;
    await store.read((db) =>
      db
        .update(schema.commands)
        .set({ status: reply.statusCode, response: body })
        .where(eq(schema.commands.commandId, ctx.commandId)),
    );
    return payload;
  });
}

/** Repeats come within minutes; a week is plenty. */
export const pruneCommands = (store: Store) =>
  store.read((db) =>
    db.delete(schema.commands).where(lt(schema.commands.createdAt, new Date(Date.now() - KEEP_MS))),
  );
