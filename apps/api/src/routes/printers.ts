import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  hqPrintersSchema,
  newId,
  NO_STATION,
  RELAY_OFFLINE_AFTER_MS,
  relayPrinterInputSchema,
  TEST_PRINT_VALID_MS,
  uuidSchema,
  type HqPrinters,
  type PrinterCommand,
  type PrinterCommandResult,
  type RelayPrinter,
  type RelayPrinterSettings,
} from '@tably/domain';
import { and, asc, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertLocationAccess, conflict, locationScope } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';

const { devices, kitchenStations, locations, printerCommands, relayStreams, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const locationParam = z.object({ locationId: uuidSchema });
const printerParam = z.object({ locationId: uuidSchema, printerId: uuidSchema });
const requested = z.object({ commandId: uuidSchema, printerId: uuidSchema });

const DAY_MS = 86_400_000;

/**
 * What HQ still wants from the Relay of a location, oldest first. A test page asked for too long ago is not printed any
 * more; setting a printer up waits for as long as the Relay is away.
 */
export async function waitingCommands(tx: Tx, locationId: string): Promise<PrinterCommand[]> {
  const old = and(
    eq(printerCommands.locationId, locationId),
    eq(printerCommands.status, 'waiting'),
    eq(printerCommands.kind, 'test'),
    lt(printerCommands.createdAt, new Date(Date.now() - TEST_PRINT_VALID_MS)),
  );
  await tx
    .update(printerCommands)
    .set({ status: 'expired', detail: 'The Relay was out of reach', finishedAt: new Date() })
    .where(old);
  const rows = await tx
    .select()
    .from(printerCommands)
    .where(and(eq(printerCommands.locationId, locationId), eq(printerCommands.status, 'waiting')))
    .orderBy(asc(printerCommands.createdAt), asc(printerCommands.id))
    .limit(100);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    printerId: r.printerId,
    printer: r.printer,
  }));
}

/** The Relay's word on commands it was given; each ends once. */
export async function finishCommands(
  tx: Tx,
  locationId: string,
  results: readonly PrinterCommandResult[],
): Promise<void> {
  for (const r of results)
    await tx
      .update(printerCommands)
      .set({ status: r.status, detail: r.detail, finishedAt: new Date() })
      .where(
        and(
          eq(printerCommands.id, r.id),
          eq(printerCommands.locationId, locationId),
          inArray(printerCommands.status, ['waiting', 'expired']),
        ),
      );
}

/**
 * HQ > Devices > Printers. The Relay keeps a location's printers (they must print with the internet down), so HQ shows
 * what the Relay last reported and asks it for changes and test prints: it collects them within its 15 seconds.
 */
export const printerRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('devices:manage');

  const relayAt = async (tx: Tx, locationId: string) =>
    (
      await tx
        .select({ device: devices, stream: relayStreams })
        .from(devices)
        .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
        .where(
          and(
            eq(devices.locationId, locationId),
            eq(devices.kind, 'relay'),
            isNull(devices.revokedAt),
          ),
        )
    )[0];

  app.get(
    '/printers',
    {
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary: "Each location's printers as its Relay last reported them, and what waits for it",
        security: bearer,
        response: { 200: hqPrintersSchema, ...errors },
      },
    },
    async (req): Promise<HqPrinters> =>
      withTenant(db, req.user.org, async (tx) => {
        const now = Date.now();
        const places = await tx
          .select()
          .from(locations)
          .where(and2(locationScope(req.user), eq(locations.kind, 'venue')))
          .orderBy(asc(locations.name));
        const ids = places.map((p) => p.id);
        if (ids.length === 0) return { locations: [] };
        const relays = await tx
          .select({ device: devices, stream: relayStreams })
          .from(devices)
          .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
          .where(
            and(
              inArray(devices.locationId, ids),
              eq(devices.kind, 'relay'),
              isNull(devices.revokedAt),
            ),
          );
        const stations = await tx
          .select()
          .from(kitchenStations)
          .where(eq(kitchenStations.isActive, true))
          .orderBy(asc(kitchenStations.sortOrder), asc(kitchenStations.name));
        const commands = await tx
          .select()
          .from(printerCommands)
          .where(
            and(
              inArray(printerCommands.locationId, ids),
              gte(printerCommands.createdAt, new Date(now - DAY_MS)),
            ),
          )
          .orderBy(desc(printerCommands.createdAt), desc(printerCommands.id))
          .limit(200);
        // One that waits longer than a day is still waiting.
        const older = await tx
          .select()
          .from(printerCommands)
          .where(
            and(
              inArray(printerCommands.locationId, ids),
              eq(printerCommands.status, 'waiting'),
              lt(printerCommands.createdAt, new Date(now - DAY_MS)),
            ),
          )
          .orderBy(desc(printerCommands.createdAt));
        return {
          locations: places.map((l) => {
            const r = relays.find((x) => x.device.locationId === l.id);
            const seen = r?.device.lastSeenAt ?? null;
            return {
              locationId: l.id,
              locationName: l.name,
              relay: r
                ? {
                    name: r.device.name,
                    online: !!seen && now - seen.getTime() < RELAY_OFFLINE_AFTER_MS,
                    lastSeenAt: seen ? seen.toISOString() : null,
                    manageable: !!r.stream?.printers,
                    reportedAt: r.stream?.printersAt?.toISOString() ?? null,
                  }
                : null,
              printers: r?.stream?.printers ?? [],
              stations: [
                ...stations
                  .filter((s) => s.businessId === l.businessId)
                  .map((s) => ({ id: s.id, name: s.name })),
                { id: NO_STATION, name: 'Items without a station' },
              ],
              commands: [...commands, ...older]
                .filter((c) => c.locationId === l.id)
                .map((c) => ({
                  id: c.id,
                  kind: c.kind,
                  printerId: c.printerId,
                  printerName: c.printerName,
                  status:
                    c.kind === 'test' &&
                    c.status === 'waiting' &&
                    now - c.createdAt.getTime() > TEST_PRINT_VALID_MS
                      ? ('expired' as const)
                      : c.status,
                  detail: c.detail,
                  requestedByName: c.requestedByName,
                  createdAt: c.createdAt.toISOString(),
                  finishedAt: c.finishedAt ? c.finishedAt.toISOString() : null,
                })),
            };
          }),
        };
      }),
  );

  /** Queue something for the location's Relay. */
  async function ask(
    req: FastifyRequest,
    locationId: string,
    of: (known: RelayPrinter[]) => {
      kind: PrinterCommand['kind'];
      printerId: string;
      printerName: string;
      printer?: RelayPrinterSettings;
    },
  ) {
    return withTenant(db, req.user.org, async (tx) => {
      const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
      if (!loc) throw notFound('Location not found');
      assertLocationAccess(req.user, loc);
      await assertVenue(tx, loc.id);
      const relay = await relayAt(tx, loc.id);
      if (!relay)
        throw conflict('Printers print through the Relay: pair one with this location', 'NO_RELAY');
      if (!relay.stream?.printers)
        throw conflict(
          'This Relay is too old to take printers from HQ (or has not connected yet): update it, or use its console',
          'RELAY_TOO_OLD',
        );
      const c = of(relay.stream.printers);
      const [me] = await tx
        .select({ name: users.displayName })
        .from(users)
        .where(eq(users.id, req.user.sub));
      const [row] = await tx
        .insert(printerCommands)
        .values({
          orgId: loc.orgId,
          locationId: loc.id,
          kind: c.kind,
          printerId: c.printerId,
          printerName: c.printerName,
          printer: c.printer ?? null,
          requestedByName: me?.name ?? 'HQ',
        })
        .returning({ id: printerCommands.id });
      return { commandId: row!.id, printerId: c.printerId };
    });
  }

  const known = (list: RelayPrinter[], id: string) => {
    const p = list.find((x) => x.id === id);
    if (!p) throw notFound('That printer is not on the Relay (any more)');
    return p;
  };

  app.post(
    '/locations/:locationId/printers',
    {
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary: "Add a printer to the location's Relay",
        security: bearer,
        params: locationParam,
        body: relayPrinterInputSchema,
        response: { 202: requested, ...errors },
      },
    },
    async (req, reply) =>
      reply.code(202).send(
        await ask(req, req.params.locationId, () => ({
          kind: 'save',
          printerId: newId(),
          printerName: req.body.name,
          printer: req.body,
        })),
      ),
  );

  app.put(
    '/locations/:locationId/printers/:printerId',
    {
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary: 'Change a printer: its address, paper, and what it prints',
        security: bearer,
        params: printerParam,
        body: relayPrinterInputSchema,
        response: { 202: requested, ...errors },
      },
    },
    async (req, reply) =>
      reply.code(202).send(
        await ask(req, req.params.locationId, (list) => ({
          kind: 'save',
          printerId: known(list, req.params.printerId).id,
          printerName: req.body.name,
          printer: req.body,
        })),
      ),
  );

  for (const [method, path, kind, summary] of [
    ['DELETE', '', 'remove', 'Remove a printer from the Relay'],
    ['POST', '/test', 'test', 'Print a test page (not printed when the Relay is away for 10 min)'],
  ] as const)
    app.route({
      method,
      url: `/locations/:locationId/printers/:printerId${path}`,
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary,
        security: bearer,
        params: printerParam,
        response: { 202: requested, ...errors },
      },
      handler: async (req, reply) =>
        reply.code(202).send(
          await ask(req, req.params.locationId, (list) => {
            const p = known(list, req.params.printerId);
            return { kind, printerId: p.id, printerName: p.name };
          }),
        ),
    });
};
