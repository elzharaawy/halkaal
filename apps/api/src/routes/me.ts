import { schema } from '@tably/db/pg';
import {
  authTokensSchema,
  changePasswordSchema,
  errorResponseSchema,
  TOKEN_TYPES,
  updateProfileSchema,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuthService } from '../auth/service';
import { withTenant, type Db } from '../db';
import { notFound } from '../errors';

const meSchema = z.object({
  user: z.object({ id: z.uuid(), displayName: z.string(), email: z.string().nullable() }),
  tokenType: z.enum(TOKEN_TYPES),
  organisation: z.object({ id: z.uuid(), name: z.string() }),
  membership: z.object({
    id: z.uuid(),
    role: z.string(),
    businessId: z.uuid().nullable(),
    locationId: z.uuid().nullable(),
    permissions: z.array(z.string()),
  }),
});

const errors = { 400: errorResponseSchema, 401: errorResponseSchema, 403: errorResponseSchema };
const bearer = [{ bearerAuth: [] }];

export const meRoutes: FastifyPluginAsyncZod<{ db: Db; auth: AuthService }> = async (
  app,
  { db, auth },
) => {
  app.patch(
    '/me',
    {
      preHandler: app.requireUser,
      // Your own name and password are yours whatever the subscription says.
      config: { readOnlyOk: true },
      schema: {
        tags: ['auth'],
        summary: 'Change your own name (tablets show it from their next staff list)',
        security: bearer,
        body: updateProfileSchema,
        response: { 200: updateProfileSchema, ...errors },
      },
    },
    async (req) => {
      const [row] = await db
        .update(schema.users)
        .set({ displayName: req.body.displayName })
        .where(eq(schema.users.id, req.user.sub))
        .returning({ displayName: schema.users.displayName });
      return row!;
    },
  );

  app.post(
    '/me/password',
    {
      preHandler: app.requireUser,
      config: {
        readOnlyOk: true,
        // Per session: HQ's server calls for everyone from one address.
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          keyGenerator: (req) => req.headers.authorization ?? req.ip,
        },
      },
      schema: {
        tags: ['auth'],
        summary:
          'Change your own password: ends all your HQ sessions and answers new tokens for this one',
        security: bearer,
        body: changePasswordSchema,
        response: { 200: authTokensSchema, ...errors },
      },
    },
    async (req) =>
      auth.changePassword(
        { userId: req.user.sub, orgId: req.user.org },
        req.body.currentPassword,
        req.body.newPassword,
        req.headers['user-agent'],
      ),
  );

  app.get(
    '/me',
    {
      preHandler: app.requireAuth,
      schema: {
        tags: ['auth'],
        summary: 'The signed-in user and their current tenant scope',
        security: [{ bearerAuth: [] }],
        response: { 200: meSchema, 401: errorResponseSchema },
      },
    },
    async (req) => {
      const claims = req.user;
      const [user] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, claims.sub))
        .limit(1);
      // Read the organisation through RLS: it is only visible inside its own tenant scope.
      const [org] = await withTenant(db, claims.org, (tx) =>
        tx
          .select()
          .from(schema.organisations)
          .where(eq(schema.organisations.id, claims.org))
          .limit(1),
      );
      if (!user || !org) throw notFound('User or organisation no longer exists');
      return {
        user: { id: user.id, displayName: user.displayName, email: user.email },
        tokenType: claims.typ,
        organisation: { id: org.id, name: org.name },
        membership: {
          id: claims.mid,
          role: claims.role,
          businessId: claims.bid,
          locationId: claims.lid,
          permissions: claims.perms,
        },
      };
    },
  );
};
