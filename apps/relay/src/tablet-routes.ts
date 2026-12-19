import { schema } from '@tably/db/sqlite';
import {
  newId,
  pairDeviceRequestSchema,
  relayTabletCodeRequestSchema,
  type PairedDevice,
  type RelayTablet,
  type RelayTabletCode,
} from '@tably/domain';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, randomInt } from 'node:crypto';
import { RelayError, sha256, type RelayAuth } from './auth';
import type { Store } from './store';

const { tablets, tabletCodes } = schema;
const CODE_MINUTES = 10;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The console runs on the venue PC: making pairing codes and listing tablets answer only there, not to
 * other machines on the venue network.
 */
export function consoleOnly(req: FastifyRequest) {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? ''))
    throw new RelayError(403, 'CONSOLE_ONLY', 'Open the Relay console on the venue PC');
}

/** Tablet pairing by QR code (plan §3 step 4): works offline, HQ learns of the tablet from an event. */
export function registerTabletRoutes(
  app: FastifyInstance,
  {
    auth,
    store,
    appUrl,
  }: { auth: RelayAuth; store: Store; appUrl: (kind: 'terminal' | 'kds') => string },
) {
  app.post('/relay/tablet-codes', async (req, reply): Promise<RelayTabletCode> => {
    consoleOnly(req);
    auth.venue();
    const parsed = relayTabletCodeRequestSchema.safeParse(req.body);
    if (!parsed.success)
      throw new RelayError(400, 'VALIDATION_ERROR', 'Request is invalid', parsed.error.issues);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + CODE_MINUTES * 60_000);
    await store.read((db) =>
      db.insert(tabletCodes).values({ codeHash: sha256(code), ...parsed.data, expiresAt }),
    );
    reply.code(201);
    return {
      code,
      ...parsed.data,
      expiresAt: expiresAt.toISOString(),
      url: `${appUrl(parsed.data.kind)}?pair=${code}`,
    };
  });

  app.get('/relay/tablets', async (req): Promise<{ tablets: RelayTablet[] }> => {
    consoleOnly(req);
    const { snapshot } = auth.venue();
    const local = await store.read((db) => db.select().from(tablets).orderBy(tablets.pairedAt));
    return {
      tablets: [
        ...snapshot.devices.map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          pairedOn: 'hq' as const,
          lastSeenAt: null,
        })),
        ...local.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          pairedOn: 'relay' as const,
          lastSeenAt: t.lastSeenAt ? t.lastSeenAt.toISOString() : null,
        })),
      ],
    };
  });

  // A 6-digit code is guessable with enough tries: at most 10 a minute from one address.
  const tries = new Map<string, { n: number; since: number }>();
  app.post('/api/v1/devices/pair', async (req): Promise<PairedDevice> => {
    const ip = req.socket.remoteAddress ?? '';
    const t = tries.get(ip);
    const now = Date.now();
    if (t && now - t.since < 60_000 && t.n >= 10)
      throw new RelayError(429, 'RATE_LIMITED', 'Too many tries: wait a minute');
    tries.set(
      ip,
      t && now - t.since < 60_000 ? { n: t.n + 1, since: t.since } : { n: 1, since: now },
    );

    const parsed = pairDeviceRequestSchema.safeParse(req.body);
    if (!parsed.success)
      throw new RelayError(400, 'VALIDATION_ERROR', 'Request is invalid', parsed.error.issues);
    const { identity } = auth.venue();
    const deviceToken = randomBytes(32).toString('base64url');
    const device = await store.write(identity, async (w) => {
      const [code] = await w.db
        .update(tabletCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(tabletCodes.codeHash, sha256(parsed.data.code)),
            isNull(tabletCodes.usedAt),
            gt(tabletCodes.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!code)
        throw new RelayError(404, 'INVALID_PAIRING_CODE', 'That code is wrong or has expired');
      const row = {
        id: newId(),
        name: code.name,
        kind: code.kind,
        tokenHash: sha256(deviceToken),
        pairedAt: new Date(),
      };
      await w.db.insert(tablets).values(row);
      w.emit({
        type: 'device.paired',
        occurredAt: row.pairedAt.toISOString(),
        by: { membershipId: null, name: null, deviceId: row.id },
        device: { id: row.id, name: row.name, kind: row.kind, tokenHash: row.tokenHash },
      });
      return row;
    });
    tries.delete(ip);
    return {
      deviceToken,
      device: {
        id: device.id,
        name: device.name,
        kind: device.kind,
        orgId: identity.orgId,
        businessId: identity.businessId,
        businessName: identity.businessName,
        locationId: identity.locationId,
        locationName: identity.locationName,
      },
    };
  });
}
