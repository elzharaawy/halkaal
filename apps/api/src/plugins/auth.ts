import fastifyJwt from '@fastify/jwt';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import '../auth/claims';
import type { Permission } from '@tably/domain';
import { sha256 } from '../auth/crypto';
import type { Db } from '../db';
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

async function authPlugin(app: FastifyInstance, opts: { db: Db; jwtSecret: string }) {
  await app.register(fastifyJwt, { secret: opts.jwtSecret });

  app.decorate('requireAuth', async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
    } catch {
      throw unauthorized();
    }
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
  });
}

export default fp(authPlugin, { name: 'tably-auth' });
