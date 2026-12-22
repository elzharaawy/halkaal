import { schema } from '@tably/db/pg';
import {
  createStaffSchema,
  errorResponseSchema,
  resetPinSchema,
  staffMemberSchema,
  updateStaffSchema,
  uuidSchema,
} from '@tably/domain';
import { asc, eq, sql, type and } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  and2,
  assertLocationAccess,
  conflict,
  isOrgWide,
  isUniqueViolation,
  membershipScope,
} from '../authz';
import type { AccessClaims } from '../auth/claims';
import { hashSecret } from '../auth/crypto';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';

const { memberships, users, roles, locations } = schema;
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const params = z.object({ membershipId: uuidSchema });

const staffColumns = {
  membershipId: memberships.id,
  userId: users.id,
  displayName: users.displayName,
  email: users.email,
  roleKey: roles.key,
  roleName: roles.name,
  businessId: memberships.businessId,
  locationId: memberships.locationId,
  locationName: locations.name,
  hasPin: sql<boolean>`${memberships.pinHash} is not null`,
  hasPassword: sql<boolean>`${users.passwordHash} is not null`,
  isActive: sql<boolean>`${memberships.isActive} and ${users.isActive}`,
  pinLockedUntil: memberships.pinLockedUntil,
};

const baseQuery = (tx: Tx) =>
  tx
    .select(staffColumns)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .leftJoin(locations, eq(locations.id, memberships.locationId));

const toDto = (r: Awaited<ReturnType<typeof listRows>>[number]) => ({
  ...r,
  pinLockedUntil:
    r.pinLockedUntil && r.pinLockedUntil.getTime() > Date.now()
      ? r.pinLockedUntil.toISOString()
      : null,
});
const listRows = (tx: Tx, where?: ReturnType<typeof and>) =>
  baseQuery(tx).where(where).orderBy(asc(users.displayName));

export const staffRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('staff:manage');

  /** Load one membership the principal is allowed to manage, or throw 404/403. */
  async function loadManaged(tx: Tx, claims: AccessClaims, id: string) {
    const [row] = await baseQuery(tx).where(and2(eq(memberships.id, id), membershipScope(claims)));
    if (!row) throw notFound('Staff member not found');
    return row;
  }

  app.get(
    '/staff',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Staff and HQ users in scope, optionally for one location',
        security: bearer,
        querystring: z.object({ locationId: uuidSchema.optional() }),
        response: { 200: z.object({ staff: z.array(staffMemberSchema) }), ...errors },
      },
    },
    async (req) => {
      const { locationId } = req.query;
      const rows = await withTenant(db, req.user.org, (tx) =>
        listRows(
          tx,
          and2(
            membershipScope(req.user),
            locationId ? eq(memberships.locationId, locationId) : undefined,
          ),
        ),
      );
      return { staff: rows.map(toDto) };
    },
  );

  app.post(
    '/staff',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Create a staff member (PIN for terminals, email + password for HQ)',
        security: bearer,
        body: createStaffSchema,
        response: { 201: staffMemberSchema, ...errors },
      },
    },
    async (req, reply) => {
      const c = req.user;
      const body = req.body;
      if (body.roleKey === 'owner' && !c.perms.includes('org:manage'))
        throw forbidden('Only owners can create owners');
      if (body.roleKey === 'bookkeeper' && !c.perms.includes('finance:manage'))
        throw forbidden('Only finance managers can add bookkeepers');
      if (body.roleKey === 'payroll_admin' && !c.perms.includes('payroll:run'))
        throw forbidden('Only people who run payroll can add payroll admins');
      if (!body.locationId && !isOrgWide(c))
        throw forbidden('You can only add staff to a location', 'OUT_OF_SCOPE');

      const [pinHash, passwordHash] = await Promise.all([
        body.pin ? hashSecret(body.pin) : null,
        body.password ? hashSecret(body.password) : null,
      ]);

      try {
        const created = await withTenant(db, c.org, async (tx) => {
          const [role] = await tx.select().from(roles).where(eq(roles.key, body.roleKey));
          if (!role) throw notFound('Role not found');

          let businessId: string | null = null;
          if (body.locationId) {
            const [loc] = await tx
              .select()
              .from(locations)
              .where(eq(locations.id, body.locationId));
            if (!loc) throw notFound('Location not found');
            assertLocationAccess(c, loc);
            businessId = loc.businessId;
          }

          let userId: string;
          if (body.email) {
            const [existing] = await tx
              .select({ id: users.id })
              .from(users)
              .where(sql`lower(${users.email}) = ${body.email}`);
            if (existing) userId = existing.id;
            else {
              const [u] = await tx
                .insert(users)
                .values({ email: body.email, displayName: body.displayName, passwordHash })
                .returning({ id: users.id });
              userId = u!.id;
            }
          } else {
            const [u] = await tx
              .insert(users)
              .values({ displayName: body.displayName })
              .returning({ id: users.id });
            userId = u!.id;
          }

          const [m] = await tx
            .insert(memberships)
            .values({
              orgId: c.org,
              userId,
              roleId: role.id,
              businessId,
              locationId: body.locationId ?? null,
              pinHash,
            })
            .returning({ id: memberships.id });
          const [row] = await listRows(tx, eq(memberships.id, m!.id));
          return toDto(row!);
        });
        return reply.code(201).send(created);
      } catch (err) {
        if (isUniqueViolation(err))
          throw conflict('That person already has access at this scope', 'ALREADY_MEMBER');
        throw err;
      }
    },
  );

  app.patch(
    '/staff/:membershipId',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Rename, change role, or deactivate a staff member',
        security: bearer,
        params,
        body: updateStaffSchema,
        response: { 200: staffMemberSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      const patch = req.body;
      return withTenant(db, c.org, async (tx) => {
        const target = await loadManaged(tx, c, req.params.membershipId);
        if (target.membershipId === c.mid && patch.isActive === false) {
          throw new AppError(400, 'CANNOT_DEACTIVATE_SELF', 'You cannot deactivate yourself');
        }
        if (
          (patch.roleKey === 'owner' || target.roleKey === 'owner') &&
          !c.perms.includes('org:manage')
        ) {
          throw forbidden('Only owners can change owners');
        }
        if (
          (patch.roleKey === 'bookkeeper' || target.roleKey === 'bookkeeper') &&
          !c.perms.includes('finance:manage')
        ) {
          throw forbidden('Only finance managers can change bookkeepers');
        }
        if (
          (patch.roleKey === 'payroll_admin' || target.roleKey === 'payroll_admin') &&
          !c.perms.includes('payroll:run')
        ) {
          throw forbidden('Only people who run payroll can change payroll admins');
        }
        if (patch.roleKey) {
          const [role] = await tx.select().from(roles).where(eq(roles.key, patch.roleKey));
          if (!role) throw notFound('Role not found');
          await tx
            .update(memberships)
            .set({ roleId: role.id })
            .where(eq(memberships.id, target.membershipId));
        }
        if (patch.isActive !== undefined) {
          await tx
            .update(memberships)
            // The time matters to a Relay that keeps trading before it hears (plan §8.4).
            .set({ isActive: patch.isActive, deactivatedAt: patch.isActive ? null : new Date() })
            .where(eq(memberships.id, target.membershipId));
        }
        if (patch.displayName) {
          await tx
            .update(users)
            .set({ displayName: patch.displayName })
            .where(eq(users.id, target.userId));
        }
        const [row] = await listRows(tx, eq(memberships.id, target.membershipId));
        return toDto(row!);
      });
    },
  );

  app.post(
    '/staff/:membershipId/reset-pin',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Set a new PIN (also clears any lockout)',
        security: bearer,
        params,
        body: resetPinSchema,
        response: { 200: staffMemberSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      const pinHash = await hashSecret(req.body.pin);
      return withTenant(db, c.org, async (tx) => {
        const target = await loadManaged(tx, c, req.params.membershipId);
        if (!target.locationId)
          throw new AppError(400, 'NO_PIN_SCOPE', 'PINs belong to a location-level membership');
        await tx
          .update(memberships)
          // A Relay keeps taking the old PIN until it hears; the time lets the cloud flag that (plan §8.4).
          .set({ pinHash, failedPinAttempts: 0, pinLockedUntil: null, pinChangedAt: new Date() })
          .where(eq(memberships.id, target.membershipId));
        const [row] = await listRows(tx, eq(memberships.id, target.membershipId));
        return toDto(row!);
      });
    },
  );

  app.post(
    '/staff/:membershipId/unlock',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Clear a PIN lockout',
        security: bearer,
        params,
        response: { 200: staffMemberSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      return withTenant(db, c.org, async (tx) => {
        const target = await loadManaged(tx, c, req.params.membershipId);
        await tx
          .update(memberships)
          .set({ failedPinAttempts: 0, pinLockedUntil: null })
          .where(eq(memberships.id, target.membershipId));
        const [row] = await listRows(tx, eq(memberships.id, target.membershipId));
        return toDto(row!);
      });
    },
  );
};
