import { schema } from '@tably/db/pg';
import {
  createPairingCodeSchema,
  deviceSchema,
  errorResponseSchema,
  pairDeviceRequestSchema,
  pairedDeviceSchema,
  pairingCodeSchema,
  RELAY_OFFLINE_AFTER_MS,
  REVOKED_DEVICES_RELAY_VERSION,
  uuidSchema,
  type Device,
  type DeviceStops,
} from '@tably/domain';
import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { and2, assertLocationAccess, locationScope } from '../authz';
import { randomToken, sha256 } from '../auth/crypto';
import { withTenant, type Db } from '../db';
import { assertVenue } from '../head-office';
import { AppError, notFound } from '../errors';
import { isAtLeast } from '../relay/older';

const { devices, devicePairingCodes, locations, relayStreams } = schema;
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const PAIRING_CODE_TTL_MINUTES = 10;

/** When a device at a location with this Relay stops once it is revoked (`DEVICE_STOPS`). */
function stopsAt(relay: { seenAt: Date | null; version: string | null }): DeviceStops {
  const offline = !relay.seenAt || Date.now() - relay.seenAt.getTime() > RELAY_OFFLINE_AFTER_MS;
  // One that has not said its version yet, and is not heard either, is offline first of all.
  if (relay.version || !offline)
    if (!isAtLeast(relay.version, REVOKED_DEVICES_RELAY_VERSION)) return 'update';
  return offline ? 'offline' : 'soon';
}

export const deviceRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('devices:manage');

  app.get(
    '/devices',
    {
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary: 'Registered terminals, kitchen displays and Relays',
        security: bearer,
        response: { 200: z.object({ devices: z.array(deviceSchema) }), ...errors },
      },
    },
    async (req) => {
      const rows = await withTenant(db, req.user.org, (tx) =>
        tx
          .select({
            id: devices.id,
            name: devices.name,
            kind: devices.kind,
            locationId: devices.locationId,
            locationName: locations.name,
            lastSeenAt: devices.lastSeenAt,
            revokedAt: devices.revokedAt,
            relayToldAt: devices.relayToldAt,
            createdAt: devices.createdAt,
            version: relayStreams.softwareVersion,
          })
          .from(devices)
          .innerJoin(locations, eq(locations.id, devices.locationId))
          .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
          .where(and2(locationScope(req.user)))
          .orderBy(desc(devices.createdAt)),
      );
      // Tablets and screens at a location with a Relay talk to it, not to the cloud.
      const relayAt = new Map(
        rows
          .filter((r) => r.kind === 'relay' && !r.revokedAt)
          .map((r) => [r.locationId, { seenAt: r.lastSeenAt, version: r.version }]),
      );
      const stopsOf = (r: (typeof rows)[number]): DeviceStops => {
        const relay = r.kind === 'relay' ? undefined : relayAt.get(r.locationId);
        return !relay || (r.revokedAt && r.relayToldAt) ? 'now' : stopsAt(relay);
      };
      return {
        devices: rows.map(({ version: _version, relayToldAt: _toldAt, ...r }, i) => ({
          ...r,
          behindRelay: r.kind !== 'relay' && !r.revokedAt && relayAt.has(r.locationId),
          stops: stopsOf(rows[i]!),
          kind: r.kind as Device['kind'],
          lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
          revokedAt: r.revokedAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  );

  app.post(
    '/devices/pairing-codes',
    {
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary: 'Generate a one-time code (valid 10 minutes) to pair a terminal or KDS',
        security: bearer,
        body: createPairingCodeSchema,
        response: { 201: pairingCodeSchema, ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      const body = req.body;
      const created = await withTenant(db, c.org, async (tx) => {
        const [loc] = await tx.select().from(locations).where(eq(locations.id, body.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(c, loc);
        await assertVenue(tx, loc.id);

        // Housekeeping: drop codes that are used or long expired.
        await tx
          .delete(devicePairingCodes)
          .where(
            or(
              lt(devicePairingCodes.expiresAt, sql`now() - interval '1 day'`),
              sql`${devicePairingCodes.usedAt} is not null`,
            ),
          );

        for (let attempt = 0; attempt < 10; attempt++) {
          const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
          const codeHash = sha256(code);
          const [clash] = await tx
            .select({ id: devicePairingCodes.id })
            .from(devicePairingCodes)
            .where(eq(devicePairingCodes.codeHash, codeHash));
          if (clash) continue;
          const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MINUTES * 60_000);
          await tx.insert(devicePairingCodes).values({
            orgId: c.org,
            businessId: loc.businessId,
            locationId: loc.id,
            name: body.name,
            kind: body.kind,
            codeHash,
            expiresAt,
          });
          return { code, expiresAt: expiresAt.toISOString() };
        }
        throw new AppError(503, 'PAIRING_CODE_UNAVAILABLE', 'Could not generate a code, try again');
      });
      return reply.code(201).send(created);
    },
  );

  // Public: a brand-new device has no identity yet, only the code someone read out to it.
  app.post(
    '/devices/pair',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['devices'],
        summary: 'Exchange a pairing code for a long-lived device token',
        body: pairDeviceRequestSchema,
        response: { 200: pairedDeviceSchema, 400: errorResponseSchema, 404: errorResponseSchema },
      },
    },
    async (req) => {
      const deviceToken = randomToken();
      const result = await db.execute<{
        device_id: string;
        device_name: string;
        kind: 'terminal' | 'kds';
        org_id: string;
        business_id: string;
        business_name: string;
        location_id: string;
        location_name: string;
      }>(
        sql`select * from auth_consume_pairing_code(${sha256(req.body.code)}, ${sha256(deviceToken)})`,
      );
      const row = result.rows[0];
      if (!row)
        throw new AppError(404, 'INVALID_PAIRING_CODE', 'That code is wrong or has expired');
      return {
        deviceToken,
        device: {
          id: row.device_id,
          name: row.device_name,
          kind: row.kind,
          orgId: row.org_id,
          businessId: row.business_id,
          businessName: row.business_name,
          locationId: row.location_id,
          locationName: row.location_name,
        },
      };
    },
  );

  app.delete(
    '/devices/:deviceId',
    {
      preHandler: manage,
      schema: {
        tags: ['devices'],
        summary: 'Revoke a device: its token stops working immediately',
        security: bearer,
        params: z.object({ deviceId: uuidSchema }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      await withTenant(db, c.org, async (tx) => {
        const [dev] = await tx.select().from(devices).where(eq(devices.id, req.params.deviceId));
        if (!dev) throw notFound('Device not found');
        assertLocationAccess(c, { id: dev.locationId, businessId: dev.businessId });
        await tx
          .update(devices)
          .set({ revokedAt: new Date() })
          .where(and(eq(devices.id, dev.id), sql`${devices.revokedAt} is null`));
      });
      return reply.code(204).send(null);
    },
  );
};
