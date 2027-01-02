import { schema } from '@tably/db/pg';
import {
  beyondAccess,
  compareVersions,
  createRoleSchema,
  errorResponseSchema,
  newId,
  OWNER_ONLY_PERMISSIONS,
  permissionLabel,
  ROLES_RELAY_VERSION,
  rolesPageSchema,
  SYSTEM_ROLES,
  updateRoleSchema,
  uuidSchema,
  withNeeded,
  type Permission,
  type Role,
} from '@tably/domain';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { conflict, isForeignKeyViolation, isOrgWide, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { nameOf } from '../finance/bank';

const { devices, locations, memberships, relayStreams, roles } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const idParam = z.object({ id: uuidSchema });
const saved = z.object({ id: uuidSchema, key: z.string() });
type RoleRow = typeof roles.$inferSelect;

/** An owner of the whole organisation: roles are shared by every location. */
const mayEdit = (c: AccessClaims) =>
  c.role === 'owner' && isOrgWide(c) && c.perms.includes('org:manage');

const systemOrder = (key: string) => {
  const i = (SYSTEM_ROLES as readonly string[]).indexOf(key);
  return i < 0 ? SYSTEM_ROLES.length : i;
};

/**
 * Roles (HQ > Staff > Roles): the five that come with Tably, which nobody changes, and the ones owners make by copying
 * one of them. The rules are `@tably/domain` `roles.ts`; the database refuses the app a change to the five and an owner's
 * right in any other (migration 0128). A changed role counts from the next request (`requireAuth` reads it again).
 */
export const roleRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('staff:manage');
  const owner = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!mayEdit(req.user)) throw forbidden('Only owners make and change roles', 'OWNERS_ONLY');
  };

  /** What the role will do: with what each choice needs, and nothing its maker may not do or that makes an owner. */
  function chosen(c: AccessClaims, permissions: readonly Permission[]): Permission[] {
    const all = withNeeded(permissions);
    const refused = [
      ...all.filter((p) => OWNER_ONLY_PERMISSIONS.includes(p)),
      ...beyondAccess(all, c.perms),
    ];
    if (refused.length)
      throw forbidden(
        `A role cannot be given this: ${refused.map(permissionLabel).join('; ')}`,
        'BEYOND_YOUR_ACCESS',
      );
    return all;
  }

  const nameTaken = (e: unknown) =>
    isUniqueViolation(e) ? conflict('A role with that name exists', 'NAME_TAKEN') : e;

  async function customRole(tx: Tx, id: string): Promise<RoleRow> {
    const [row] = await tx.select().from(roles).where(eq(roles.id, id)).for('update');
    if (!row) throw notFound('Role not found');
    if (row.isSystem)
      throw conflict(`${row.name} comes with Tably and does not change: copy it`, 'SYSTEM_ROLE');
    return row;
  }

  app.get(
    '/roles',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Roles, what each may do, how many people have it, and whether you may give it',
        security: bearer,
        response: { 200: rolesPageSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const rows = await tx.select().from(roles).orderBy(asc(roles.name));
        const counts = new Map(
          (
            await tx
              .select({ id: memberships.roleId, n: count() })
              .from(memberships)
              .groupBy(memberships.roleId)
          ).map((r) => [r.id, r.n]),
        );
        const relays = await tx
          .select({ name: locations.name, version: relayStreams.softwareVersion })
          .from(devices)
          .innerJoin(locations, eq(locations.id, devices.locationId))
          .leftJoin(relayStreams, eq(relayStreams.deviceId, devices.id))
          .where(and(eq(devices.kind, 'relay'), isNull(devices.revokedAt)))
          .orderBy(asc(locations.name));
        const nameByKey = new Map(rows.map((r) => [r.key, r.name]));
        return {
          canEdit: mayEdit(req.user),
          oldRelays: relays
            .filter((r) => r.version && compareVersions(r.version, ROLES_RELAY_VERSION) < 0)
            .map((r) => r.name),
          roles: rows
            .sort((a, b) => systemOrder(a.key) - systemOrder(b.key))
            .map((r): Role => ({
              id: r.id,
              key: r.key,
              name: r.name,
              isSystem: r.isSystem,
              copiedFrom: r.copiedFrom ? (nameByKey.get(r.copiedFrom) ?? null) : null,
              permissions: r.permissions,
              people: counts.get(r.id) ?? 0,
              canGive: beyondAccess(r.permissions, req.user.perms).length === 0,
              updatedByName: r.updatedByName,
            })),
        };
      }),
  );

  app.post(
    '/roles',
    {
      preHandler: owner,
      schema: {
        tags: ['staff'],
        summary: 'Make a role by copying one of the five and choosing what it may do (owners only)',
        security: bearer,
        body: createRoleSchema,
        response: { 201: saved, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const permissions = chosen(req.user, b.permissions);
      try {
        const out = await withTenant(db, req.user.org, async (tx) => {
          const [row] = await tx
            .insert(roles)
            .values({
              orgId: req.user.org,
              key: `custom-${newId()}`,
              name: b.name,
              permissions,
              copiedFrom: b.copyOf,
              updatedByName: await nameOf(tx, req.user.sub),
            })
            .returning({ id: roles.id, key: roles.key });
          return row!;
        });
        return reply.code(201).send(out);
      } catch (e) {
        throw nameTaken(e);
      }
    },
  );

  app.put(
    '/roles/:id',
    {
      preHandler: owner,
      schema: {
        tags: ['staff'],
        summary:
          'Rename a role you made or change what it may do; everyone who has it follows at once (owners only)',
        security: bearer,
        params: idParam,
        body: updateRoleSchema,
        response: { 200: saved, ...errors },
      },
    },
    async (req) => {
      const permissions = chosen(req.user, req.body.permissions);
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const role = await customRole(tx, req.params.id);
          await tx
            .update(roles)
            .set({
              name: req.body.name,
              permissions,
              updatedByName: await nameOf(tx, req.user.sub),
              updatedAt: new Date(),
            })
            .where(eq(roles.id, role.id));
          return { id: role.id, key: role.key };
        });
      } catch (e) {
        throw nameTaken(e);
      }
    },
  );

  app.delete(
    '/roles/:id',
    {
      preHandler: owner,
      schema: {
        tags: ['staff'],
        summary: 'Delete a role you made that nobody has (owners only)',
        security: bearer,
        params: idParam,
        response: { 200: saved, ...errors },
      },
    },
    async (req) => {
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const role = await customRole(tx, req.params.id);
          await tx.delete(roles).where(eq(roles.id, role.id));
          return { id: role.id, key: role.key };
        });
      } catch (e) {
        if (isForeignKeyViolation(e))
          throw conflict('People have this role: give them another one first', 'ROLE_IN_USE');
        throw e;
      }
    },
  );
};
