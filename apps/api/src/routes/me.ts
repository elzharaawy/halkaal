import { schema } from '@tably/db/pg';
import { errorResponseSchema, TOKEN_TYPES } from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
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

export const meRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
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
