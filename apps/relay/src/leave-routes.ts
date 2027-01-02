import { myLeaveQuerySchema, myLeaveRequestSchema, type MyLeave } from '@tably/domain';
import type { FastifyInstance } from 'fastify';
import { RelayError, type RelayAuth } from './auth';
import { fromCloud, type OnlineLink } from './online-routes';
import { parse } from './parse';

const NEEDS = 'Asking for leave needs';

/**
 * Leave on the Relay's tablets: the cloud's `/terminal/leave*` paths, passed on to it (signed) for the person signed in.
 * Balances and other leave live in the cloud, so it needs the internet; everything else on the tablet works without.
 */
export function registerLeaveRoutes(
  app: FastifyInstance,
  { auth, link }: { auth: RelayAuth; link: () => OnlineLink | null },
) {
  const cloud = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<MyLeave> => {
    const l = link();
    if (!l) throw new RelayError(503, 'RELAY_NOT_PAIRED', 'This Relay is not paired with Tably');
    try {
      return await l.call<MyLeave>(method, path, body);
    } catch (err) {
      throw fromCloud(err, NEEDS);
    }
  };

  app.get('/api/v1/terminal/leave', async (req) => {
    const { mid } = await auth.staff(req);
    const query = parse(myLeaveQuerySchema, req.query);
    return cloud('GET', `/relay/staff/${mid}/leave?${new URLSearchParams(query)}`);
  });

  app.post('/api/v1/terminal/leave-requests', async (req, reply) => {
    const { mid } = await auth.staff(req);
    const body = parse(myLeaveRequestSchema, req.body);
    return reply.code(201).send(await cloud('POST', `/relay/staff/${mid}/leave-requests`, body));
  });
}
