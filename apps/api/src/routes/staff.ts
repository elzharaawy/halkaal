import { schema } from '@tably/db/pg';
import {
  beyondAccess,
  createStaffSchema,
  errorResponseSchema,
  permissionLabel,
  resetPinSchema,
  staffDetailsSchema,
  staffMemberSchema,
  staffOverviewSchema,
  updateStaffSchema,
  uuidSchema,
} from '@tably/domain';
import { asc, eq, isNull, or, sql, type and } from 'drizzle-orm';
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
import { loadStaffDetails, loadStaffOverview } from '../labour/staff-pages';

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
  rolePermissions: roles.permissions,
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

const toDto = ({ rolePermissions: _, ...r }: Awaited<ReturnType<typeof listRows>>[number]) => ({
  ...r,
  pinLockedUntil:
    r.pinLockedUntil && r.pinLockedUntil.getTime() > Date.now()
      ? r.pinLockedUntil.toISOString()
      : null,
});
const listRows = (tx: Tx, where?: ReturnType<typeof and>) =>
  baseQuery(tx).where(where).orderBy(asc(users.displayName));

/**
 * Nobody gives more access than they have, nor changes (or sets the PIN of) someone who may do more: a new PIN is a way
 * to sign in as them.
 */
function assertWithin(c: AccessClaims, role: { name: string; permissions: readonly string[] }) {
  const more = beyondAccess(role.permissions, c.perms);
  if (more.length)
    throw forbidden(
      `${role.name} can do more than you: ${more.slice(0, 3).map(permissionLabel).join('; ')}`,
      'BEYOND_YOUR_ACCESS',
    );
}

/** The role somebody is given, held so that it cannot change meanwhile. */
async function roleToGive(tx: Tx, c: AccessClaims, key: string) {
  const [role] = await tx.select().from(roles).where(eq(roles.key, key)).for('share');
  if (!role) throw notFound('Role not found');
  assertWithin(c, role);
  return role;
}

/**
 * Where somebody gets access: one location, or all of them (`null`), which only somebody who has all locations may give
 * (`isOrgWide`).
 */
async function placeToGive(tx: Tx, c: AccessClaims, locationId: string | null) {
  if (!locationId) {
    if (!isOrgWide(c))
      throw forbidden(
        'Only someone with access to all locations can give access to all locations',
        'OUT_OF_SCOPE',
      );
    return { businessId: null, locationId: null };
  }
  const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
  if (!loc) throw notFound('Location not found');
  assertLocationAccess(c, loc);
  return { businessId: loc.businessId, locationId: loc.id };
}

const alreadyMember = () =>
  conflict('That person already has access at this scope', 'ALREADY_MEMBER');

export const staffRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('staff:manage');

  /** Load one membership the principal is allowed to change, or throw 404/403. */
  async function loadManaged(tx: Tx, claims: AccessClaims, id: string) {
    const [row] = await baseQuery(tx).where(and2(eq(memberships.id, id), membershipScope(claims)));
    if (!row) throw notFound('Staff member not found');
    assertWithin(claims, { name: row.displayName, permissions: row.rolePermissions });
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
            // People with all locations (or all of its business's) have this one too.
            locationId
              ? or(
                  eq(memberships.locationId, locationId),
                  and2(
                    isNull(memberships.locationId),
                    sql`(${memberships.businessId} is null or ${memberships.businessId} = (
                      select l.business_id from locations l where l.id = ${locationId}))`,
                  ),
                )
              : undefined,
          ),
        ),
      );
      return { staff: rows.map(toDto) };
    },
  );

  app.get(
    '/staff/overview',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Staff directory with status, shifts, leave and job roles for /staff',
        security: bearer,
        querystring: z.object({ locationId: uuidSchema.optional() }),
        response: { 200: staffOverviewSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, (tx) => loadStaffOverview(tx, req.user, req.query.locationId)),
  );

  app.get(
    '/staff/:membershipId',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary:
          'One staff member: profile, pay/leave (when permitted), this week and recent activity',
        security: bearer,
        params,
        querystring: z.object({ locationId: uuidSchema.optional() }),
        response: { 200: staffDetailsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, (tx) =>
        loadStaffDetails(tx, req.user, req.params.membershipId, req.query.locationId),
      ),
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

      const [pinHash, passwordHash] = await Promise.all([
        body.pin ? hashSecret(body.pin) : null,
        body.password ? hashSecret(body.password) : null,
      ]);

      try {
        const created = await withTenant(db, c.org, async (tx) => {
          const role = await roleToGive(tx, c, body.roleKey);

          const place = await placeToGive(tx, c, body.locationId ?? null);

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
              ...place,
              pinHash,
            })
            .returning({ id: memberships.id });
          const [row] = await listRows(tx, eq(memberships.id, m!.id));
          return toDto(row!);
        });
        return reply.code(201).send(created);
      } catch (err) {
        if (isUniqueViolation(err)) throw alreadyMember();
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
        summary:
          'Rename, change role or location (null = all locations), or deactivate a staff member',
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
        if (patch.roleKey) {
          const role = await roleToGive(tx, c, patch.roleKey);
          await tx
            .update(memberships)
            .set({ roleId: role.id })
            .where(eq(memberships.id, target.membershipId));
        }
        // Sent back as it was with the rest of the form, it is no change (somebody may have all of one business).
        if (patch.locationId !== undefined && patch.locationId !== target.locationId) {
          // An owner who left themselves one location could not take it back.
          if (target.membershipId === c.mid)
            throw new AppError(
              400,
              'CANNOT_CHANGE_OWN_LOCATIONS',
              'You cannot change your own locations: ask someone else with access to all of them',
            );
          const place = await placeToGive(tx, c, patch.locationId);
          if (!place.locationId && !target.hasPassword)
            throw conflict(
              'They sign in with a PIN only, which works at one location: all locations needs an HQ login',
              'NEEDS_HQ_LOGIN',
            );
          try {
            await tx.transaction((sp) =>
              sp
                .update(memberships)
                .set({
                  ...place,
                  // A PIN belongs to one location.
                  ...(!place.locationId && target.hasPin
                    ? {
                        pinHash: null,
                        failedPinAttempts: 0,
                        pinLockedUntil: null,
                        pinChangedAt: new Date(),
                      }
                    : {}),
                })
                .where(eq(memberships.id, target.membershipId)),
            );
          } catch (err) {
            if (isUniqueViolation(err)) throw alreadyMember();
            throw err;
          }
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
