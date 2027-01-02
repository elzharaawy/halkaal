import fastifyJwt from '@fastify/jwt';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import '../auth/claims';
import type { Permission } from '@tably/domain';
import { sha256 } from '../auth/crypto';
import { schema } from '@tably/db/pg';
import { withTenant, type Db } from '../db';
import { forbidden, unauthorized } from '../errors';

export interface DeviceContext {
  deviceId: string;
  deviceName: string;
  orgId: string;
  businessId: string;
  locationId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    device?: DeviceContext;
  }
  interface FastifyInstance {
    /** preHandler: any valid access token (HQ user or staff). */
    requireAuth: (req: FastifyRequest) => Promise<void>;
    /** preHandler: an HQ user token. */
    requireUser: (req: FastifyRequest) => Promise<void>;
    /** preHandler: a registered device (x-device-token header). */
    requireDevice: (req: FastifyRequest) => Promise<void>;
    /** preHandler factory: an HQ user whose role grants the permission. */
    requirePermission: (permission: Permission) => (req: FastifyRequest) => Promise<void>;
  }
}

export const DEVICE_TOKEN_HEADER = 'x-device-token';

/** HQ shows a device as online when it was seen this recently; touches are throttled to it. */
const SEEN_EVERY_MS = 30_000;

async function authPlugin(app: FastifyInstance, opts: { db: Db; jwtSecret: string }) {
  await app.register(fastifyJwt, { secret: opts.jwtSecret });
  const lastTouched = new Map<string, number>();

  /** Record that a device called in (for "Online · 12s ago" in HQ), at most every 30 s. */
  const touch = (device: DeviceContext) => {
    const now = Date.now();
    if (now - (lastTouched.get(device.deviceId) ?? 0) < SEEN_EVERY_MS) return;
    lastTouched.set(device.deviceId, now);
    withTenant(opts.db, device.orgId, (tx) =>
      tx
        .update(schema.devices)
        .set({ lastSeenAt: new Date(now) })
        .where(eq(schema.devices.id, device.deviceId)),
    ).catch((err: unknown) => app.log.warn({ err }, 'could not record device last seen'));
  };

  app.decorate('requireAuth', async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
    } catch {
      throw unauthorized();
    }
    // What they may do, and where, is read again each time: a role or location changed or taken away counts at once,
    // not when the token runs out.
    const { rows } = await opts.db.execute<{
      session_epoch: number;
      role_key: string | null;
      permissions: string[] | null;
      business_id: string | null;
      location_id: string | null;
    }>(sql`select * from auth_access(${req.user.sub}, ${req.user.mid})`);
    const now = rows[0];
    // A password change signs out the person's other HQ sessions.
    if (!now || (req.user.typ === 'user' && now.session_epoch !== (req.user.ep ?? 0)))
      throw unauthorized('Your password was changed: sign in again', 'SESSION_ENDED');
    if (!now.role_key || !now.permissions)
      throw unauthorized('Your access was removed', 'SESSION_ENDED');
    if (req.user.typ === 'user') {
      req.user.bid = now.business_id;
      req.user.lid = now.location_id;
    } else if (
      // A tablet session is for the tablet's location: it ends when their access no longer covers it.
      now.location_id
        ? now.location_id !== req.user.lid
        : now.business_id && now.business_id !== req.user.bid
    )
      throw unauthorized('Your access to this location was removed', 'SESSION_ENDED');
    req.user.role = now.role_key;
    req.user.perms = now.permissions;
  });

  app.decorate('requireUser', async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (req.user.typ !== 'user') throw forbidden('This endpoint needs an HQ user session');
  });

  app.decorate('requirePermission', (permission: Permission) => async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!req.user.perms.includes(permission))
      throw forbidden(`Missing permission ${permission}`, 'MISSING_PERMISSION');
  });

  app.decorate('requireDevice', async (req: FastifyRequest) => {
    const token = req.headers[DEVICE_TOKEN_HEADER];
    if (typeof token !== 'string' || token.length < 10) {
      throw unauthorized('Device token required', 'DEVICE_UNAUTHORIZED');
    }
    // The device isn't tied to a tenant yet, so look it up through a narrow SECURITY DEFINER
    // function rather than reading the RLS-protected devices table directly.
    const result = await opts.db.execute<{
      device_id: string;
      device_name: string;
      org_id: string;
      business_id: string;
      location_id: string;
    }>(sql`select * from auth_device_by_token_hash(${sha256(token)})`);
    const row = result.rows[0];
    if (!row) throw unauthorized('Unknown or revoked device', 'DEVICE_UNAUTHORIZED');
    req.device = {
      deviceId: row.device_id,
      deviceName: row.device_name,
      orgId: row.org_id,
      businessId: row.business_id,
      locationId: row.location_id,
    };
    touch(req.device);
  });
}

export default fp(authPlugin, { name: 'tably-auth' });
