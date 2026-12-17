import {
  authTokensSchema,
  errorResponseSchema,
  loginRequestSchema,
  pinLoginRequestSchema,
  refreshRequestSchema,
  switchOrgRequestSchema,
  staffListItemSchema,
  staffTokenSchema,
} from '@tably/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuthService } from '../auth/service';
import { DEVICE_TOKEN_HEADER } from '../plugins/auth';

const rateLimit = { max: 20, timeWindow: '1 minute' };
const errors = { 400: errorResponseSchema, 401: errorResponseSchema, 403: errorResponseSchema };
const deviceHeaders = z.object({ [DEVICE_TOKEN_HEADER]: z.string() });

export const authRoutes: FastifyPluginAsyncZod<{ auth: AuthService }> = async (app, { auth }) => {
  app.post(
    '/auth/login',
    {
      config: { rateLimit },
      schema: {
        tags: ['auth'],
        summary: 'HQ sign-in with email and password',
        body: loginRequestSchema,
        response: { 200: authTokensSchema, ...errors },
      },
    },
    async (req) =>
      auth.login(req.body.email, req.body.password, req.body.orgId, req.headers['user-agent']),
  );

  app.post(
    '/auth/refresh',
    {
      config: { rateLimit },
      schema: {
        tags: ['auth'],
        summary: 'Rotate a refresh token for a new access token',
        body: refreshRequestSchema,
        response: { 200: authTokensSchema, ...errors },
      },
    },
    async (req) => auth.refresh(req.body.refreshToken, req.headers['user-agent']),
  );

  app.post(
    '/auth/switch-org',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['auth'],
        summary: 'Switch the signed-in HQ user to another organisation',
        security: [{ bearerAuth: [] }],
        body: switchOrgRequestSchema,
        response: { 200: authTokensSchema, ...errors },
      },
    },
    async (req) => auth.switchOrg(req.user.sub, req.body.orgId, req.headers['user-agent']),
  );

  app.post(
    '/auth/logout',
    {
      schema: {
        tags: ['auth'],
        summary: 'Revoke a refresh token',
        body: refreshRequestSchema,
        response: { 204: z.null(), 400: errorResponseSchema },
      },
    },
    async (req, reply) => {
      await auth.logout(req.body.refreshToken);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/terminal/staff',
    {
      preValidation: app.requireDevice,
      schema: {
        tags: ['terminal'],
        summary: "Staff who can sign in with a PIN at this device's location",
        headers: deviceHeaders,
        response: { 200: z.object({ staff: z.array(staffListItemSchema) }), ...errors },
      },
    },
    async (req) => ({ staff: await auth.staffForDevice(req.device!) }),
  );

  app.post(
    '/auth/pin-login',
    {
      preValidation: app.requireDevice,
      config: { rateLimit },
      schema: {
        tags: ['auth', 'terminal'],
        summary: 'Staff sign-in on a registered terminal: tap your name, enter your PIN',
        headers: deviceHeaders,
        body: pinLoginRequestSchema,
        response: { 200: staffTokenSchema, ...errors, 423: errorResponseSchema },
      },
    },
    async (req) => auth.pinLogin(req.device!, req.body.membershipId, req.body.pin),
  );
};
