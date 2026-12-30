import {
  errorResponseSchema,
  NOTIFICATION_PERMISSIONS,
  notificationListSchema,
  notificationQuerySchema,
  notificationReadAllInputSchema,
  notificationReadInputSchema,
  notificationSchema,
} from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withTenant, type Db } from '../db';
import { forbidden } from '../errors';
import { countUnread, loadNotifications, markAllRead, markRead } from '../notifications/feed';

const security = [{ bearerAuth: [] }];
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
};

/** HQ's bell and its page: what happened where I may look, and what of it I have read. */
export const notificationRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const guard = async (req: FastifyRequest) => {
    await app.requireUser(req);
    if (!NOTIFICATION_PERMISSIONS.some((p) => req.user.perms.includes(p)))
      throw forbidden('Your role gets no notifications', 'MISSING_PERMISSION');
  };

  app.get(
    '/me/notifications',
    {
      preHandler: guard,
      schema: {
        tags: ['hq'],
        summary: 'My notifications, newest first: those my permissions and locations let me see',
        security,
        querystring: notificationQuerySchema,
        response: { 200: notificationListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const now = new Date();
        const list = await loadNotifications(tx, req.user, req.query, now);
        return {
          ...list,
          unread: (await countUnread(tx, req.user, now)) ?? 0,
          now: now.toISOString(),
        };
      }),
  );

  // Reading is not a change to the business's data: it works while HQ is read-only.
  const config = { readOnlyOk: true };

  app.post(
    '/me/notifications/read',
    {
      preHandler: guard,
      config,
      schema: {
        tags: ['hq'],
        summary: 'I have read these (again changes nothing). Answers those I may see',
        security,
        body: notificationReadInputSchema,
        response: { 200: z.object({ rows: z.array(notificationSchema) }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { items } = req.body;
        const { rows } = await loadNotifications(tx, req.user, { items, limit: items.length });
        await markRead(tx, req.user, rows);
        return { rows: rows.map((r) => ({ ...r, unread: false })) };
      }),
  );

  app.post(
    '/me/notifications/read-all',
    {
      preHandler: guard,
      config,
      schema: {
        tags: ['hq'],
        summary: 'I have read everything up to this moment',
        security,
        body: notificationReadAllInputSchema,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, (tx) => markAllRead(tx, req.user, req.body.until));
      return reply.code(204).send(null);
    },
  );
};
